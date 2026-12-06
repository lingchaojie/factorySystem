from io import BytesIO
import json
import tempfile
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

from worker import ReleaseWorker, download_archive


class ArchiveTests(unittest.TestCase):
    @patch("worker.DOWNLOAD_PART_BYTES", 4)
    @patch("worker.urllib.request.urlopen")
    def test_download_assembles_exact_ranges_including_the_final_short_part(self, urlopen):
        data = b"0123456789"

        def get_part(request, timeout):
            first, last = map(int, request.get_header("Range").split("=")[1].split("-"))
            response = BytesIO(data[first:last + 1])
            response.status = 206
            response.headers = {"Content-Range": f"bytes {first}-{last}/{len(data)}"}
            return response

        urlopen.side_effect = get_part
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "archive.tar.gz"
            download_archive("https://example.com/archive", archive, len(data))
            self.assertEqual(archive.read_bytes(), data)
        self.assertEqual(urlopen.call_count, 3)

    @patch("worker.urllib.request.urlopen")
    def test_download_rejects_an_unexpected_range_response(self, urlopen):
        response = BytesIO(b"1234")
        response.status = 206
        response.headers = {"Content-Range": "bytes 1-4/5"}
        urlopen.return_value = response
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError, "invalid release archive range"):
                download_archive("https://example.com/archive", Path(directory) / "archive.tar.gz", 4)

    @patch("worker.archive_holes", return_value=[(4, 8)])
    @patch("worker.urllib.request.urlopen")
    def test_download_resumes_without_truncating_existing_bytes(self, urlopen, _holes):
        response = BytesIO(b"efgh")
        response.status = 206
        response.headers = {"Content-Range": "bytes 4-7/8"}
        urlopen.return_value = response
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "archive.tar.gz"
            archive.write_bytes(b"abcd" + bytes(4))
            download_archive("https://example.com/archive", archive, 8)
            self.assertEqual(archive.read_bytes(), b"abcdefgh")
        self.assertEqual(urlopen.call_args.args[0].get_header("Range"), "bytes=4-7")


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.worker = ReleaseWorker(Path("."), Path("."), "example/factory", "http://127.0.0.1")
        self.worker.compose = Mock(side_effect=["schema", "web-container", "old-revision"])
        self.worker.prepare_image = Mock(return_value="new-image")
        self.worker.update = Mock()
        self.worker.set_image = Mock()
        self.worker.wait_for_release = Mock()
        self.worker.retire_images = Mock()
        self.job = {
            "id": "deploytest",
            "status": "queued",
            "schemaSha256": "schema",
            "releaseRevision": "new-revision",
        }

    def states(self):
        return [call.args[1] for call in self.worker.update.call_args_list]

    @patch("worker.run", return_value="old-image-id")
    def test_release_only_succeeds_after_readiness(self, docker):
        self.worker.wait_for_release.return_value = True
        self.worker.deploy(self.job)
        self.assertEqual(self.states(), ["preparing", "switching", "verifying", "succeeded"])
        self.worker.set_image.assert_called_once_with("new-image")
        docker.assert_any_call("docker", "image", "tag", "old-image-id",
                               "factory-system-release:rollback-deploytest")

    @patch("worker.run", return_value="old-image-id")
    def test_failed_readiness_restarts_the_previous_image(self, _docker):
        self.worker.wait_for_release.side_effect = [False, True]
        self.worker.deploy(self.job)
        self.assertEqual(self.states(), [
            "preparing", "switching", "verifying", "rolling_back", "rolled_back"
        ])
        self.assertEqual(
            [call.args[0] for call in self.worker.set_image.call_args_list],
            ["new-image", "factory-system-release:rollback-deploytest"],
        )

    def test_prepare_failure_keeps_existing_web(self):
        self.worker.prepare_image.side_effect = ValueError("checksum mismatch")
        with self.assertRaises(ValueError):
            self.worker.deploy(self.job)
        self.assertEqual(self.states(), ["preparing", "failed"])
        self.worker.set_image.assert_not_called()

    def test_incompatible_migration_does_not_download_image(self):
        self.worker.compose = Mock(return_value="unrelated-schema")
        self.worker.deploy(self.job)
        self.assertEqual(self.states(), ["preparing", "failed"])
        self.worker.prepare_image.assert_not_called()

    def test_interrupted_switch_resumes_by_restoring_previous_image(self):
        self.job.update(status="switching", previousImage="old", previousRevision="old-revision")
        self.worker.wait_for_release.return_value = True
        self.worker.deploy(self.job)
        self.assertEqual(self.states(), ["rolling_back", "rolled_back"])
        self.worker.set_image.assert_called_once_with("old")
        self.worker.prepare_image.assert_not_called()

    @patch("worker.read_json")
    def test_catalog_requires_the_published_archive_digest(self, read_json):
        revision = "a" * 40
        checksum = "b" * 64
        read_json.return_value = {
            "revision": revision,
            "archiveSize": 1000,
            "archiveSha256": checksum,
            "schemaSha256": "c" * 64,
        }
        archive = {"name": "factory-web.tar.gz", "size": 1000, "digest": f"sha256:{checksum}"}
        release = {
            "tag_name": f"production-{revision}",
            "target_commitish": revision,
            "assets": [archive, {"name": "factory-release.json"}],
        }
        self.assertEqual(self.worker.release_job(release)["releaseRevision"], revision)
        manifest = read_json.return_value
        read_json.reset_mock()
        release["body"] = json.dumps(manifest)
        self.assertEqual(self.worker.release_job(release)["releaseRevision"], revision)
        read_json.assert_not_called()
        archive["digest"] = f"sha256:{'d' * 64}"
        self.assertIsNone(self.worker.release_job(release))

    def test_only_expected_images_can_enter_the_compose_override(self):
        with tempfile.TemporaryDirectory() as folder:
            worker = ReleaseWorker(Path("."), Path(folder), "example/factory", "http://127.0.0.1")
            with self.assertRaises(ValueError):
                worker.write_image_override("other-registry/image:latest")
            worker.write_image_override(f"factory-system-release:{'a' * 40}")
            self.assertIn('entrypoint: ["npm", "run", "start"]', worker.override.read_text())
