"""Fixtures for the *upload* path (a vocal file the user already recorded elsewhere).

A real uploaded vocal is usually loud: exported from a DAW or normalized in a phone app, so it
peaks right at 0 dBFS. These files reproduce exactly that case and add the two shapes people
actually upload: a stereo WAV (phone/DAW export) and a 320 kbps MP3.

  upload-vocal-44k-stereo.wav   voice-like tone + vibrato + breath gaps, normalised to 0.9999
  upload-vocal-44k-stereo.mp3   the same take as a 320 kbps MP3 (lossy source, still 0 dBFS)
  upload-vocal-48k-mono.wav     mono 48 kHz version (device-rate mismatch)

The signal is deterministic (fixed seed) so every run can compare against it sample by sample.
"""
from pathlib import Path

import numpy as np
import soundfile as sf

HERE = Path(__file__).resolve().parent
DUR = 8.0
F0 = 196.0  # G3, a comfortable singing fundamental


def voice(fs: float, dur: float = DUR, seed: int = 7) -> np.ndarray:
    rng = np.random.default_rng(seed)
    t = np.arange(int(fs * dur)) / fs
    # ±35 cents vibrato at 5.2 Hz, like a held note (frequency in cents, then integrate)
    cents = 35.0 * np.sin(2 * np.pi * 5.2 * t)
    inst = F0 * np.power(2.0, cents / 1200.0)
    phase = 2 * np.pi * np.cumsum(inst) / fs
    sig = np.zeros_like(t)
    for h, amp in enumerate([1.0, 0.55, 0.34, 0.22, 0.14, 0.09, 0.06], start=1):
        sig += amp * np.sin(h * phase + rng.uniform(0, 2 * np.pi))
    # breath gaps: the line is not a continuous tone
    env = np.ones_like(t)
    for start, length in [(1.6, 0.35), (3.3, 0.5), (5.4, 0.3), (6.7, 0.45)]:
        i0, i1 = int(start * fs), int((start + length) * fs)
        env[i0:i1] = 0.0
    # consonant-ish noise bursts before each phrase
    for start in (1.2, 2.9, 5.0, 6.4):
        i0, i1 = int(start * fs), int((start + 0.18) * fs)
        n = rng.normal(0, 1, i1 - i0)
        n = n - np.convolve(n, np.ones(9) / 9, mode="same")
        env[i0:i1] += 0.25 * n / (np.abs(n).max() + 1e-9)
    sig *= env
    sig /= np.abs(sig).max()
    return sig.astype(np.float32)


def main() -> None:
    sr = 44100
    mono = voice(sr)
    # slight stereo width (2 ms delay on R) — a DAW export, not a dual mono file
    right = np.roll(mono, int(0.002 * sr)) * 0.96
    stereo = np.stack([mono, right], axis=1)
    stereo = stereo / np.abs(stereo).max() * 0.9999
    sf.write(HERE / "upload-vocal-44k-stereo.wav", stereo, sr, subtype="PCM_16")
    sf.write(HERE / "upload-vocal-44k-stereo.mp3", stereo, sr, format="MP3", subtype="MPEG_LAYER_III")
    mono48 = voice(48000)
    mono48 = mono48 / np.abs(mono48).max() * 0.9999
    sf.write(HERE / "upload-vocal-48k-mono.wav", mono48.astype(np.float32), 48000, subtype="PCM_24")

    for name in ("upload-vocal-44k-stereo.wav", "upload-vocal-44k-stereo.mp3", "upload-vocal-48k-mono.wav"):
        info = sf.info(str(HERE / name))
        x, fsr = sf.read(str(HERE / name), always_2d=True)
        print(f"{name:30s} {info.samplerate} Hz {info.channels}ch {info.duration:.2f}s "
              f"peak={np.abs(x).max():.4f} fmt={info.format}/{info.subtype}")


if __name__ == "__main__":
    main()
