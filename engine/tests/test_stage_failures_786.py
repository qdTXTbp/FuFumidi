"""Bounded conversion diagnostics for the resident worker and CLI."""
import json
import pytest
import engine_perf as perf


@pytest.fixture(autouse=True)
def isolated():
    perf.reset_execution()
    yield
    perf.reset_execution()


def test_failed_segment_retains_device_stage_without_credentials_or_file_paths():
    try:
        with perf.execution_stage("load", "cpu"):
            pass
        with perf.execution_stage("infer", "vulkan:2"):
            raise RuntimeError(
                "CUDA out of memory\nAuthorization: Bearer top.secret\n"
                "https://download.invalid/path?token=secret\n"
                "hf_sensitive\n'C:\\Users\\private\\Music\\source.wav' '/home/user/secret.wav'")
    except RuntimeError as exc:
        result = perf.failure_result(exc)
    assert result["ok"] is False
    assert [(v["name"], v["ok"], v["device"]) for v in result["stage_times"]] == [
        ("load", True, "cpu"), ("infer", False, "vulkan")]
    assert "CUDA out of memory" in result["error"]
    assert "test_stage_failures_786.py:" in result["error"]
    assert all(word not in json.dumps(result) for word in ("private", "secret", "invalid", "sensitive", "source.wav", "/home"))
    perf.reset_execution()
    assert perf.execution_result() == {}


def test_error_size_bounded_without_losing_technical_cause():
    msg = perf.failure_result(ValueError("bad argument " * 1500))
    assert len(msg["error"]) < 820
    assert "stage_times" not in msg
