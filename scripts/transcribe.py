"""Local-only English timestamp adapter. All diagnostics go to stderr."""
import hashlib
import json
import os
import sys
import wave
from importlib.metadata import version
from pathlib import Path

# Some native runtimes log to stdout on import. Reserve a separate descriptor
# for the single JSON reply; send their output to stderr along with Python logs.
if __name__ == "__main__":
    reply = os.fdopen(os.dup(1), "w", encoding="utf-8")
    os.dup2(2, 1)

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
import numpy as np
from faster_whisper import WhisperModel


def transcribe(directory, source):
    model_dir = Path(directory).resolve(strict=True)
    # Without tokenizer.json some faster-whisper versions try a remote tokenizer.
    if not all((model_dir / name).is_file() for name in ["model.bin", "tokenizer.json", "config.json"]):
        raise ValueError("Incomplete local model directory")
    with (model_dir / "model.bin").open("rb") as stream:
        model_hash = hashlib.file_digest(stream, "sha256").hexdigest()[:16]
    # The service already decoded and duration-checked this file. Never reopen
    # arbitrary containers via the ASR library or reinterpret multi-channel PCM.
    with wave.open(source, "rb") as stream:
        if (stream.getframerate(), stream.getnchannels(), stream.getsampwidth(), stream.getcomptype()) != (16000, 1, 2, "NONE"):
            raise ValueError("Expected a 16 kHz mono PCM16 WAV from the recording service")
        pcm = stream.readframes(stream.getnframes())
    samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
    model = WhisperModel(str(model_dir), device="cpu", compute_type="int8",
                         local_files_only=True, cpu_threads=4)
    segments, _ = model.transcribe(samples, language="en", word_timestamps=True,
                                   vad_filter=True, condition_on_previous_text=False)
    spans = []
    for segment in segments:
        text = segment.text.strip()
        start, end = round(segment.start * 1000), round(segment.end * 1000)
        if not text or end <= start:
            continue
        words = []
        for word in segment.words or []:
            left, right = round(word.start * 1000), round(word.end * 1000)
            if not word.word.strip() or right <= left:
                continue
            words.append({"startMs": left, "endMs": right, "text": word.word.strip()})
        spans.append({"startMs": start, "endMs": end, "text": text, "words": words})
    return {"version": f"faster-whisper:{version('faster-whisper')}:{model_hash}:en-v1", "spans": spans}


if __name__ == "__main__":
    print(json.dumps(transcribe(*sys.argv[1:]), ensure_ascii=False, allow_nan=False), file=reply, flush=True)
