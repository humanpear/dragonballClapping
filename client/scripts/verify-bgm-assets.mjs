import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

// The result scene deliberately reuses menu.mp3 as a separate one-shot track.
const TRACKS = ["menu.mp3", "battle.mp3"];
const MAX_FILE_SIZE_BYTES = 4 * 1024 * 1024;
// The supplied, playable masters are 64/80 kbps. Re-encoding them at a higher
// bitrate would add download weight without restoring any source detail.
const ALLOWED_BITRATES_KBPS = new Set([64, 80, 96, 112, 128, 160]);

function readSynchsafeInteger(bytes) {
  return (
    ((bytes[0] & 0x7f) << 21) |
    ((bytes[1] & 0x7f) << 14) |
    ((bytes[2] & 0x7f) << 7) |
    (bytes[3] & 0x7f)
  );
}

function findFirstFrame(bytes) {
  let offset = 0;
  if (bytes.subarray(0, 3).toString("ascii") === "ID3" && bytes.length >= 10) {
    offset = 10 + readSynchsafeInteger(bytes.subarray(6, 10));
  }

  for (let index = offset; index < bytes.length - 4; index += 1) {
    if (bytes[index] === 0xff && (bytes[index + 1] & 0xe0) === 0xe0) {
      return bytes.readUInt32BE(index);
    }
  }

  throw new Error("MP3 frame header not found");
}

function readBitrateKbps(bytes) {
  const header = findFirstFrame(bytes);
  const versionBits = (header >>> 19) & 0b11;
  const layerBits = (header >>> 17) & 0b11;
  const bitrateIndex = (header >>> 12) & 0b1111;

  if (versionBits === 0b01 || layerBits !== 0b01 || bitrateIndex === 0 || bitrateIndex === 15) {
    throw new Error("unsupported or invalid MP3 header");
  }

  const mpeg1Layer3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const mpeg2Layer3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  return (versionBits === 0b11 ? mpeg1Layer3 : mpeg2Layer3)[bitrateIndex];
}

let hasFailure = false;

for (const track of TRACKS) {
  const path = resolve("public", "audio", "bgm", track);

  try {
    const fileStat = await stat(path);
    if (!fileStat.isFile()) {
      throw new Error("not a file");
    }
    if (fileStat.size > MAX_FILE_SIZE_BYTES) {
      throw new Error(`larger than 4 MB (${fileStat.size} bytes)`);
    }

    const bytes = await readFile(path);
    const bitrateKbps = readBitrateKbps(bytes);
    if (!ALLOWED_BITRATES_KBPS.has(bitrateKbps)) {
      throw new Error(`bitrate must be between 64 and 160 kbps (found ${bitrateKbps})`);
    }

    console.log(`✓ ${track}: ${bitrateKbps} kbps, ${fileStat.size} bytes`);
  } catch (error) {
    hasFailure = true;
    console.error(`✗ ${track}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

if (hasFailure) {
  process.exitCode = 1;
}
