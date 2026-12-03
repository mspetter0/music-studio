"""Regenerate the microphone test fixtures used by `test/e2e_mic.py`.

The WAVs are git-ignored (they are generated, not source), so run this once before the suite:

    python3 test/fixtures/make_extmic_fixtures.py

* extmic-48k-stereo.wav — 220 Hz + harmonics, breathing envelope, 0.95 peak, stereo 48 kHz.
  Stands in for a normal external mic.
* extmic-hot-48k-stereo.wav — the same signal at 1.9 peak (+5.6 dBFS): an audio interface whose
  gain knob is far too high. This is the input that used to be recorded as a torn, fully clipped take.
* extmic-44k-mono.wav — the same tone, mono 44.1 kHz, to prove the take keeps its pitch and that the
  WAV header sample rate matches the audio context.
* extmic-96k-mono.wav — 96 kHz (studio interface rate): the take must still keep its pitch and land in
  a WAV whose header matches the audio context, not the device.
"""
from pathlib import Path

import numpy as np
import soundfile as sf

HERE = Path(__file__).resolve().parent
SR = 48000
DUR = 8.0


def voice_tone(sr: int, dur: float, amp: float) -> np.ndarray:
    t = np.arange(int(sr * dur)) / sr
    sig = (
        0.55 * np.sin(2 * np.pi * 220 * t)
        + 0.22 * np.sin(2 * np.pi * 440 * t)
        + 0.12 * np.sin(2 * np.pi * 660 * t)
        + 0.06 * np.sin(2 * np.pi * 880 * t)
    )
    sig /= np.max(np.abs(sig))
    env = 0.55 + 0.45 * np.sin(2 * np.pi * 2.5 * t - np.pi / 2)  # breathing, like a held note
    return (sig * env * amp).astype(np.float32)


def main() -> None:
    normal = voice_tone(SR, DUR, 0.95)
    sf.write(HERE / "extmic-48k-stereo.wav", np.stack([normal, normal * 0.98], axis=1), SR, subtype="PCM_16")

    hot = voice_tone(SR, DUR, 1.9)
    sf.write(HERE / "extmic-hot-48k-stereo.wav", np.stack([hot, hot * 0.98], axis=1), SR, subtype="FLOAT")

    mono = voice_tone(44100, DUR, 0.95)
    sf.write(HERE / "extmic-44k-mono.wav", mono, 44100, subtype="PCM_16")

    hi = voice_tone(96000, DUR, 0.95)
    sf.write(HERE / "extmic-96k-mono.wav", hi, 96000, subtype="PCM_16")
    print("fixtures written to", HERE)


if __name__ == "__main__":
    main()
