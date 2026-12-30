/**
 * Which of the game's own car pictures goes with a car on acevo.gg.
 *
 * acevo.gg writes "<car> - <setup>", as in "Mazda MX-5 ND Cup - Global Cup ND1". Both halves
 * are in content.kspkg: the car in system\cars.table, the setup in the car's
 * *.mechanicalcarpreset files. The game serves the picture of each combination it ships at
 * /thumbnail_bypreset/<folder>/<setup file>/<look file>, which its grid editor uses too.
 *
 * All of these files are protobuf messages; only the few text fields named here are read.
 */

/** One entry per car name; each picture is [setup, "<folder>/<setup file>/<look file>"]. */
export type CarPictures = Record<string, Array<[setup: string, picture: string]>>;

const THUMBNAIL = /^content\\cars\\([^\\]+)\\generated\\thumbnails\\([^\\]+)\.texture$/;

/** The length-delimited fields of a message, as [field number, bytes]; stops at anything unexpected. */
export function* textFields(data: Uint8Array): Generator<[number, Uint8Array]> {
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; at < data.length && shift < 35; shift += 7) {
      const byte = data[at++] as number;
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
    return -1;
  };
  while (at < data.length) {
    const tag = varint();
    if (tag < 0) return;
    const wire = tag % 8;
    if (wire === 0) {
      if (varint() < 0) return;
    } else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else if (wire === 2) {
      const size = varint();
      if (size < 0 || at + size > data.length) return;
      yield [(tag - wire) / 8, data.subarray(at, at + size)];
      at += size;
    } else return;
  }
}

const field = (data: Uint8Array, wanted: number): Uint8Array | undefined => {
  for (const [number, bytes] of textFields(data)) if (number === wanted) return bytes;
  return undefined;
};
const text = (bytes: Uint8Array | undefined) => (bytes ? new TextDecoder().decode(bytes) : "");

/** system\cars.table: car folder -> the name players see. */
export function carNames(table: Uint8Array): Map<string, string> {
  const names = new Map<string, string>();
  for (const [number, row] of textFields(field(table, 2) ?? new Uint8Array())) {
    const car = number === 3 ? field(row, 1) : undefined;
    if (!car) continue;
    const folder = text(field(car, 1));
    const name = text(field(car, 4));
    if (folder && name) names.set(folder, name);
  }
  return names;
}

/** `read` returns a file's content, or null when the game has no such file. */
export function carPictures(paths: Iterable<string>, read: (path: string) => Uint8Array | null): CarPictures {
  const table = read("system\\cars.table");
  const names = table ? carNames(table) : new Map<string, string>();
  const looks = new Map<string, Map<string, string[]>>();
  for (const path of paths) {
    const [, folder, file] = path.match(THUMBNAIL) ?? [];
    if (!folder || !file?.startsWith(`${folder}-`)) continue;
    const [setup, look, ...rest] = file.slice(folder.length + 1).split("-");
    if (!setup || !look || rest.length) continue;
    const setups = looks.get(folder) ?? new Map<string, string[]>();
    setups.set(setup, [...(setups.get(setup) ?? []), look]);
    looks.set(folder, setups);
  }
  const byNumber = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
  const pictures: CarPictures = {};
  for (const [folder, name] of names) {
    const setups = [...(looks.get(folder) ?? [])].sort(([a], [b]) => byNumber(a, b));
    if (!setups.length) continue;
    pictures[name] = setups.map(([setup, files]) => {
      const preset = read(`content\\cars\\${folder}\\presets\\${setup}.mechanicalcarpreset`);
      return [preset ? text(field(preset, 3)) : "", `${folder}/${setup}/${files.sort(byNumber)[0]}`];
    });
  }
  return pictures;
}
