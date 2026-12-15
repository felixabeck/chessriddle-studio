"""Convert the published Maia 3 (5M) checkpoint into the file the engine compiles in.

Usage: python3 convert_weights.py <output> [--checkpoint <local maia3-5m.pt>]

Needs PyTorch. Without --checkpoint it downloads the pinned checkpoint from Hugging Face. The
checkpoint must have the pinned SHA-256 either way, and the same checkpoint always gives the same
output bytes.

Output: the magic `MAIA3W01`, a u32 tensor count, then per tensor its name (u8 length, ASCII),
u8 dimension count, u32 dimensions and the values as 16-bit floats, all little-endian.
"""

import argparse
import hashlib
import io
import struct
import urllib.request
from pathlib import Path

import torch

REVISION = "b6559de2398d7140b985f28fd2c19fb5e47ddabe"
URL = f"https://huggingface.co/UofTCSSLab/Maia3-5M/resolve/{REVISION}/maia3-5m.pt"
SHA256 = "ba14208b2992d85502f5fb501934abf6aaaeb355e9f3fdf90e326911f562524f"
MAGIC = b"MAIA3W01"


def checkpoint_bytes(path):
    if path is None:
        with urllib.request.urlopen(URL, timeout=120) as response:
            data = response.read()
    else:
        data = Path(path).read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != SHA256:
        raise SystemExit(f"checkpoint has SHA-256 {digest}, expected {SHA256}")
    return data


def engine_tensors(state):
    shared = state["smolgen_shared_weight"]
    for name, tensor in sorted(state.items()):
        # Each block carries a copy of the one shared attention-bias table.
        if name.endswith(".self_attn.smolgen_weight"):
            if not torch.equal(tensor, shared):
                raise SystemExit(f"{name} differs from the shared table")
            continue
        # The thinking-time head is not used for playing.
        if name.startswith("fc_ponder"):
            continue
        yield name, tensor


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--checkpoint")
    args = parser.parse_args()

    checkpoint = io.BytesIO(checkpoint_bytes(args.checkpoint))
    loaded = torch.load(checkpoint, map_location="cpu", weights_only=True)
    tensors = list(engine_tensors(loaded.get("model_state_dict", loaded)))

    out = bytearray(MAGIC)
    out += struct.pack("<I", len(tensors))
    for name, tensor in tensors:
        encoded = name.encode("ascii")
        out += struct.pack("<B", len(encoded)) + encoded
        out += struct.pack("<B", tensor.dim()) + struct.pack(f"<{tensor.dim()}I", *tensor.shape)
        out += tensor.to(torch.float16).contiguous().numpy().astype("<f2").tobytes()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(out)
    print(f"{hashlib.sha256(out).hexdigest()}  {args.output} ({len(out)} bytes, {len(tensors)} tensors)")


if __name__ == "__main__":
    main()
