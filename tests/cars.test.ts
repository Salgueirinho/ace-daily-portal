import { expect, test } from "bun:test";
import { carNames, carPictures, textFields } from "../src/game/cars.ts";

const bytes = (value: string | number[]) => (typeof value === "string" ? [...new TextEncoder().encode(value)] : value);
const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) + 128, ...varint(Math.floor(n / 128))]);
const text = (field: number, value: string | number[]) => [
  ...varint(field * 8 + 2),
  ...varint(bytes(value).length),
  ...bytes(value),
];
const row = (folder: string, name: string) =>
  text(3, text(1, [...text(1, folder), ...text(2, `content\\cars\\${folder}`), ...text(4, name), 5 * 8, 0xdf, 0x0f]));

const TABLE = Uint8Array.from(
  text(2, [
    ...row("ks_mazda", "Mazda MX-5 ND Cup"),
    ...row("ks_huracan", "Lamborghini Huracán ST EVO2"),
    ...row("ks_new", "No Pictures"),
  ]),
);
const PRESETS: Record<string, string> = {
  ks_mazda_1: "Global Cup ND1",
  ks_mazda_2: "Global Cup ND2",
  ks_huracan_1: "Super Trofeo",
};
const read = (path: string) => {
  if (path === "system\\cars.table") return TABLE;
  const setup = path.match(/([^\\]+)\.mechanicalcarpreset$/)?.[1] ?? "";
  return PRESETS[setup] ? Uint8Array.from([...text(1, "Maker"), ...text(2, "Base"), ...text(3, PRESETS[setup])]) : null;
};
const thumb = (folder: string, setup: string, look: string) =>
  `content\\cars\\${folder}\\generated\\thumbnails\\${folder}-${setup}-${look}.texture`;

test("reads car names out of the game's table", () => {
  expect(carNames(TABLE).get("ks_huracan")).toBe("Lamborghini Huracán ST EVO2");
  expect(carNames(TABLE).size).toBe(3);
});

test("pairs every setup with its first look, in number order", () => {
  const paths = [
    thumb("ks_mazda", "ks_mazda_2", "look_1"),
    thumb("ks_mazda", "ks_mazda_1", "look_10"),
    thumb("ks_mazda", "ks_mazda_1", "look_2"),
    thumb("ks_huracan", "ks_huracan_1", "look_1"),
    `${thumb("ks_huracan", "ks_huracan_1", "look_0")}mips`,
  ];
  expect(carPictures(paths, read)).toEqual({
    "Mazda MX-5 ND Cup": [
      ["Global Cup ND1", "ks_mazda/ks_mazda_1/look_2"],
      ["Global Cup ND2", "ks_mazda/ks_mazda_2/look_1"],
    ],
    "Lamborghini Huracán ST EVO2": [["Super Trofeo", "ks_huracan/ks_huracan_1/look_1"]],
  });
});

test("a game without the table, or a damaged one, gives no pictures instead of failing", () => {
  expect(carPictures([thumb("ks_mazda", "ks_mazda_1", "look_1")], () => null)).toEqual({});
  expect([...textFields(Uint8Array.from([0x12, 0xff, 0x7f, 1, 2]))]).toEqual([]);
  expect(carNames(TABLE.subarray(0, 40)).size).toBe(0);
});
