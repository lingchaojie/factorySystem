#!/usr/bin/env python3
"""Build release manifests in CI and run the production deployment queue on the host."""

import contextlib
from concurrent.futures import ThreadPoolExecutor
import errno
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request


REVISION = re.compile(r"[a-f0-9]{40}")
DIGEST = re.compile(r"[a-f0-9]{64}")
JOB_ID = re.compile(r"[a-z0-9]{8,40}")
ARCHIVE_NAME = "factory-web.tar.gz"
MANIFEST_NAME = "factory-release.json"
IMAGE_REPOSITORY = "factory-system-release"
ACTIVE_SQL = "'queued','preparing','switching','verifying','rolling_back'"
FINAL_STATES = {"succeeded", "rolled_back", "failed"}
MAX_ARCHIVE_BYTES = 1_500_000_000
DOWNLOAD_PART_BYTES = 4 * 1024 * 1024
DOWNLOAD_WORKERS = 24
DOWNLOAD_SECONDS = 2400


def schema_digest(root):
    prisma = root / "prisma"
    digest = hashlib.sha256()
    for filename in [prisma / "schema.prisma", *sorted((prisma / "migrations").rglob("*"))]:
        if filename.is_file():
            digest.update(filename.relative_to(root).as_posix().encode())
            digest.update(b"\0")
            digest.update(hashlib.sha256(filename.read_bytes()).digest())
    return digest.hexdigest()


def sha256_file(filename):
    digest = hashlib.sha256()
    with filename.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def run(*args, input_text=None, timeout=60):
    result = subprocess.run(
        args, input=input_text, text=True, capture_output=True, timeout=timeout
    )
    if result.returncode != 0:
        raise RuntimeError(f"{args[0]} returned {result.returncode}")
    return result.stdout.strip()


def read_json(url, max_bytes=300_000):
    request = urllib.request.Request(
        url, headers={"User-Agent": "Factory-Release-Worker", "Accept": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=15) as response:
        data = response.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ValueError("release response is too large")
    return json.loads(data)


def download_part(url, filename, start, end, size, deadline, origin=None):
    position = start
    with filename.open("r+b", buffering=0) as output:
        output.seek(start)
        for attempt in range(8):
            if time.monotonic() >= deadline:
                raise TimeoutError("release archive download timed out")
            headers = {"User-Agent": "Factory-Release-Worker", "Range": f"bytes={position}-{end}"}
            try:
                request = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(request, timeout=20) as response:
                    content_range = f"bytes {position}-{end}/{size}"
                    if response.status != 206 or response.headers.get("Content-Range") != content_range:
                        raise ValueError("invalid release archive range")
                    while position <= end:
                        if time.monotonic() >= deadline:
                            raise TimeoutError("release archive download timed out")
                        length = min(256 * 1024, end - position + 1)
                        chunk = response.read(length)
                        if len(chunk) != length:
                            raise OSError("incomplete release archive range")
                        output.write(chunk)
                        position += len(chunk)
                return
            except (OSError, http.client.IncompleteRead) as error:
                if attempt == 7:
                    raise OSError("release archive range download failed") from error
                if origin and attempt >= 3:
                    url = origin


def archive_holes(filename, size):
    if not hasattr(os, "SEEK_HOLE"):
        return [(0, size)]
    holes = []
    with filename.open("rb") as handle:
        try:
            start = os.lseek(handle.fileno(), 0, os.SEEK_HOLE)
            while start < size:
                try:
                    stop = os.lseek(handle.fileno(), start, os.SEEK_DATA)
                except OSError as error:
                    if error.errno != errno.ENXIO:
                        raise
                    stop = size
                holes.append((start, stop))
                if stop == size:
                    break
                start = os.lseek(handle.fileno(), stop, os.SEEK_HOLE)
        except OSError as error:
            if error.errno in {errno.EINVAL, errno.ENOTSUP}:
                return [(0, size)]
            raise
    return holes


def download_archive(url, filename, size):
    if not filename.is_file() or filename.stat().st_size != size:
        with filename.open("wb") as output:
            output.truncate(size)
        holes = [(0, size)]
    else:
        holes = archive_holes(filename, size)
    if not holes:
        return
    asset = url
    if urllib.parse.urlsplit(url).hostname == "github.com":
        headers = {"User-Agent": "Factory-Release-Worker", "Range": "bytes=0-0"}
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=12) as response:
                redirect = urllib.parse.urlsplit(response.geturl())
                if redirect.scheme == "https" and redirect.hostname == "release-assets.githubusercontent.com":
                    asset = response.geturl()
        except OSError:
            pass  # Each part can still follow the original GitHub URL.
    deadline = time.monotonic() + DOWNLOAD_SECONDS
    with ThreadPoolExecutor(max_workers=DOWNLOAD_WORKERS) as executor:
        parts = [executor.submit(download_part, asset, filename, start,
                                 min(start + DOWNLOAD_PART_BYTES, stop) - 1, size, deadline, url)
                 for hole, stop in holes for start in range(hole, stop, DOWNLOAD_PART_BYTES)]
        try:
            for part in parts:
                part.result()
        except (OSError, ValueError):
            for part in parts:
                part.cancel()
            raise


class ReleaseWorker:
    def __init__(self, root, state, repository, health_url):
        if not re.fullmatch(r"[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+", repository):
            raise ValueError("invalid GitHub repository")
        self.repository = repository
        self.root = root
        self.state = state
        self.health_url = health_url
        self.compose_file = root / "deploy/production/docker-compose.yml"
        self.env_file = root / "deploy/production/.env.production"
        self.override = state / "web-image.yml"

    def compose(self, *args, image_override=False, input_text=None, timeout=60):
        return run(*self.compose_args(*args, image_override=image_override),
                   input_text=input_text, timeout=timeout)

    def compose_args(self, *args, image_override=False):
        files = ["-f", str(self.compose_file)]
        if image_override:
            files += ["-f", str(self.override)]
        return ("docker", "compose", "--env-file", str(self.env_file), *files, *args)

    def sql(self, query, **parameters):
        values = [f"--set={name}={value}" for name, value in parameters.items()]
        return self.compose(
            "exec", "-T", "db", "sh", "-c",
            'exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"',
            "psql", *values, input_text=query,
        )

    def asset(self, revision, name):
        if not REVISION.fullmatch(revision) or name not in {ARCHIVE_NAME, MANIFEST_NAME}:
            raise ValueError("invalid release asset")
        return f"https://github.com/{self.repository}/releases/download/production-{revision}/{name}"

    def release_job(self, release):
        tag = release.get("tag_name", "")
        if not tag.startswith("production-") or release.get("draft") or release.get("prerelease"):
            return None
        revision = tag.removeprefix("production-")
        if not REVISION.fullmatch(revision) or release.get("target_commitish") != revision:
            return None
        assets = {asset.get("name"): asset for asset in release.get("assets", [])}
        if ARCHIVE_NAME not in assets or MANIFEST_NAME not in assets:
            return None
        try:
            manifest = json.loads(release.get("body") or "")
        except (TypeError, ValueError):
            manifest = read_json(self.asset(revision, MANIFEST_NAME), max_bytes=4096)
        if not isinstance(manifest, dict):
            return None
        size = manifest.get("archiveSize")
        checksum = manifest.get("archiveSha256", "")
        schema = manifest.get("schemaSha256", "")
        if (
            manifest.get("revision") != revision
            or not DIGEST.fullmatch(checksum)
            or not DIGEST.fullmatch(schema)
            or type(size) is not int
            or not 0 < size <= MAX_ARCHIVE_BYTES
            or assets[ARCHIVE_NAME].get("size") != size
            or assets[ARCHIVE_NAME].get("digest") != f"sha256:{checksum}"
        ):
            return None
        return {"releaseRevision": revision, "archiveSha256": checksum,
                "archiveSize": size, "schemaSha256": schema}

    def refresh_catalog(self):
        url = f"https://api.github.com/repos/{self.repository}/releases?per_page=12"
        for release in read_json(url):
            try:
                job = self.release_job(release)
            except (OSError, ValueError) as error:
                print(f"Release manifest unavailable: {type(error).__name__}", flush=True)
                continue
            if job:
                self.sql(
                    """
                    INSERT INTO "ProductionRelease"
                      ("revision", "archiveSha256", "archiveSize", "schemaSha256", "publishedAt")
                    VALUES (:'revision', :'checksum', :'size'::integer, :'schema', :'published'::timestamptz)
                    ON CONFLICT ("revision") DO NOTHING;
                    """,
                    revision=job["releaseRevision"], checksum=job["archiveSha256"],
                    size=job["archiveSize"], schema=job["schemaSha256"],
                    published=release["published_at"],
                )

    def active_job(self):
        result = self.sql(
            f"""
            SELECT row_to_json(job) FROM (
              SELECT d."id", d."status", d."releaseRevision", d."previousImage",
                     d."previousRevision", r."archiveSize", r."archiveSha256", r."schemaSha256"
              FROM "ProductionDeployment" d
              JOIN "ProductionRelease" r ON r."revision" = d."releaseRevision"
              WHERE d."status" IN ({ACTIVE_SQL})
            ) job;
            """
        )
        return json.loads(result) if result else None

    def update(self, job, status, message, previous="", revision=""):
        self.sql(
            """
            UPDATE "ProductionDeployment"
            SET "status" = :'status'::"DeploymentStatus", "message" = :'message',
                "updatedAt" = now(),
                "finishedAt" = CASE WHEN :'finished'::boolean THEN now() ELSE NULL END,
                "previousImage" = COALESCE(NULLIF(:'previous',''), "previousImage"),
                "previousRevision" = COALESCE(NULLIF(:'revision',''), "previousRevision")
            WHERE "id" = :'id';
            """,
            id=job["id"], status=status, message=message,
            finished=status in FINAL_STATES, previous=previous, revision=revision,
        )

    def set_image(self, image):
        self.write_image_override(image)
        self.compose("up", "-d", "--no-build", "--no-deps", "--pull", "never", "web",
                     image_override=True, timeout=120)

    def write_image_override(self, image):
        if not re.fullmatch(r"factory-system-release:(?:[a-f0-9]{40}|rollback-[a-z0-9]{8,40})", image):
            raise ValueError("invalid deployment image")
        temporary = self.override.with_suffix(".part")
        temporary.write_text(
            f'services:\n  web:\n    image: "{image}"\n'
            '    entrypoint: ["npm", "run", "start"]\n    command: []\n',
            encoding="utf-8",
        )
        os.replace(temporary, self.override)

    def wait_for_release(self, revision):
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            try:
                if revision:
                    result = read_json(f"{self.health_url}/api/health", max_bytes=2048)
                    if result.get("status") == "ok" and result.get("revision") == revision:
                        return True
                else:
                    with urllib.request.urlopen(f"{self.health_url}/login", timeout=3) as response:
                        if response.status == 200:
                            return True
            except (OSError, ValueError):
                pass
            time.sleep(2)
        return False

    def retire_images(self, current, previous):
        images = run(
            "docker", "image", "ls", "--filter", f"reference={IMAGE_REPOSITORY}:*",
            "--format", "{{.Repository}}:{{.Tag}}",
        )
        for image in set(images.splitlines()) - {current, previous}:
            if not image.startswith(f"{IMAGE_REPOSITORY}:"):
                continue
            try:
                run("docker", "image", "rm", image, timeout=60)
            except (RuntimeError, subprocess.TimeoutExpired) as error:
                print(f"Release image retention: {error}", file=sys.stderr, flush=True)

    def prepare_image(self, job):
        revision = job["releaseRevision"]
        size = job["archiveSize"]
        if not 0 < size <= MAX_ARCHIVE_BYTES:
            raise ValueError("invalid archive size")
        download = self.asset(revision, ARCHIVE_NAME)
        staged = self.state / f"{revision}.tar.gz"
        partial = self.state / f"{revision}.partial"
        archive = staged if staged.is_file() else partial
        allocated = archive.stat().st_blocks * 512 if archive.is_file() else 0
        required_space = size * 4 - min(size, allocated) + 128 * 1024 * 1024
        if shutil.disk_usage(self.state).free < required_space:
            raise ValueError("insufficient free space")
        if archive == partial:
            download_archive(download, archive, size)
        if archive.stat().st_size != size or sha256_file(archive) != job["archiveSha256"]:
            archive.unlink()
            raise ValueError("archive checksum mismatch")
        run("docker", "load", "--input", str(archive), timeout=240)
        image = f"{IMAGE_REPOSITORY}:{revision}"
        label = run("docker", "image", "inspect", "--format",
                    '{{index .Config.Labels "org.opencontainers.image.revision"}}', image)
        if label != revision:
            raise ValueError("image revision mismatch")
        archive.unlink()
        return image

    def rollback(self, job):
        self.update(job, "rolling_back", "正在恢复发布前的镜像。")
        try:
            self.set_image(job["previousImage"])
            if not self.wait_for_release(job["previousRevision"]):
                raise RuntimeError("rollback readiness check failed")
        except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired, TypeError):
            self.update(job, "failed", "自动回滚未通过检查，请查看服务器发布日志。")
            raise
        self.update(job, "rolled_back", "新版未通过检查，上一版已恢复。")

    def deploy(self, job):
        if job["status"] in {"switching", "verifying", "rolling_back"}:
            self.rollback(job)
            return
        if not JOB_ID.fullmatch(job["id"]):
            raise ValueError("invalid deployment ID")
        self.update(job, "preparing", "正在下载并校验已构建镜像。")
        try:
            schema = self.compose("exec", "-T", "web", "printenv", "FACTORY_RELEASE_SCHEMA_SHA")
            if schema != job["schemaSha256"]:
                self.update(job, "failed", "此版本涉及数据库迁移，线上版本未切换。")
                return
            image = self.prepare_image(job)
            container = self.compose("ps", "-q", "web")
            previous_id = run("docker", "inspect", "--format", "{{.Image}}", container)
            previous_revision = self.compose("exec", "-T", "web", "printenv", "FACTORY_RELEASE_SHA")
            previous = f"{IMAGE_REPOSITORY}:rollback-{job['id']}"
            run("docker", "image", "tag", previous_id, previous)
        except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired):
            self.update(job, "failed", "镜像准备失败，线上版本仍在运行。")
            raise

        job["previousImage"] = previous
        job["previousRevision"] = previous_revision
        self.update(job, "switching", "正在重启 Web 服务。", previous, previous_revision)
        try:
            self.set_image(image)
            self.update(job, "verifying", "正在核对新版和数据库连接。")
            if not self.wait_for_release(job["releaseRevision"]):
                raise RuntimeError("release readiness check failed")
        except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired):
            self.rollback(job)
            return
        self.update(job, "succeeded", "新版已运行，版本和数据库连接检查通过。")
        self.retire_images(image, previous)

    def bootstrap(self, revision):
        if not REVISION.fullmatch(revision):
            raise ValueError("invalid bootstrap revision")
        if run("git", "-c", f"safe.directory={self.root}", "-C", str(self.root),
               "rev-parse", "HEAD") != revision:
            raise ValueError("check out the exact bootstrap revision first")

        self.state.mkdir(parents=True, exist_ok=True, mode=0o700)
        with (self.state / "worker.lock").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            release = read_json(
                f"https://api.github.com/repos/{self.repository}/releases/tags/production-{revision}"
            )
            job = self.release_job(release)
            if not job or job["schemaSha256"] != schema_digest(self.root):
                raise ValueError("bootstrap release does not match the checkout")
            print("Downloading and verifying the bootstrap image", flush=True)
            image = self.prepare_image(job)
            previous = f"{IMAGE_REPOSITORY}:rollback-bootstrap{int(time.time())}"
            container = self.compose("ps", "-q", "web")
            previous_id = run("docker", "inspect", "--format", "{{.Image}}", container)
            run("docker", "image", "tag", previous_id, previous)
            with (self.state / f"before-{revision[:12]}-{int(time.time())}.dump").open("xb") as file:
                subprocess.run(self.compose_args(
                    "exec", "-T", "db", "sh", "-c",
                    'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc',
                ), stdout=file, check=True, timeout=180)
            print("Database backup saved; applying bootstrap migrations", flush=True)
            self.write_image_override(image)
            try:
                self.compose("run", "--rm", "--no-deps", "--pull", "never", "--entrypoint",
                             "./node_modules/.bin/prisma", "web", "migrate", "deploy",
                             image_override=True, timeout=150)
            except (OSError, RuntimeError, subprocess.TimeoutExpired):
                self.write_image_override(previous)
                raise
            try:
                self.set_image(image)
                if not self.wait_for_release(revision):
                    raise RuntimeError("bootstrap readiness check failed")
            except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired):
                self.set_image(previous)
                if not self.wait_for_release(None):
                    raise RuntimeError("previous image failed to start")
                raise
            print(f"Production Web is healthy on {revision}", flush=True)

    def serve(self):
        self.state.mkdir(parents=True, exist_ok=True, mode=0o700)
        with (self.state / "worker.lock").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            refresh_at = 0
            while True:
                try:
                    job = self.active_job()
                    if job:
                        self.deploy(job)
                    elif time.monotonic() >= refresh_at:
                        refresh_at = time.monotonic() + 90
                        self.refresh_catalog()
                except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as error:
                    print(f"Release worker: {error}", file=sys.stderr, flush=True)
                time.sleep(3)


if __name__ == "__main__":
    command = sys.argv[1]
    if command == "schema":
        print(schema_digest(Path(sys.argv[2])))
    elif command == "manifest":
        archive = Path(sys.argv[2])
        print(json.dumps({
            "revision": sys.argv[3],
            "archiveSha256": sha256_file(archive),
            "archiveSize": archive.stat().st_size,
            "schemaSha256": schema_digest(Path(sys.argv[4])),
        }))
    elif command in {"serve", "bootstrap"}:
        worker = ReleaseWorker(
            Path(os.environ["FACTORY_RELEASE_ROOT"]),
            Path(os.environ["FACTORY_RELEASE_STATE"]),
            os.environ["FACTORY_RELEASE_REPO"],
            os.environ.get("FACTORY_RELEASE_HEALTH_URL", "http://127.0.0.1:18080"),
        )
        if command == "serve":
            worker.serve()
        else:
            worker.bootstrap(sys.argv[2])
    else:
        sys.exit("Usage: worker.py {schema|manifest|serve|bootstrap}")
