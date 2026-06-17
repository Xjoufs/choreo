import type { Dancer } from "../types/choreography";

export const dancers: Dancer[] = [
  {
    id: 1,
    label: "Dancer 01",
    position: { x: 16, y: 16 },
    aiPath: "M16 16 C12 25 14 33 25 34 C18 37 12 42 15 50"
  },
  {
    id: 2,
    label: "Dancer 02",
    position: { x: 36, y: 32 },
    aiPath: "M36 32 C24 39 22 50 30 59 C20 66 24 75 32 82"
  },
  {
    id: 3,
    label: "Dancer 03",
    position: { x: 15, y: 55 },
    aiPath: "M15 55 C30 47 38 62 30 70 C19 68 12 74 18 83"
  },
  {
    id: 4,
    label: "Dancer 04",
    position: { x: 46, y: 45 },
    aiPath: "M45 45 C35 42 31 35 27 29",
    correctedPath: "M46 45 C59 55 55 67 52 73 C48 82 43 86 39 92",
    correctionPoints: [
      { x: 46, y: 45 },
      { x: 52, y: 73 },
      { x: 39, y: 92 }
    ]
  },
  {
    id: 5,
    label: "Dancer 05",
    position: { x: 76, y: 19 },
    aiPath: "M76 19 C65 18 62 28 70 34 C78 31 78 25 76 19"
  },
  {
    id: 6,
    label: "Dancer 06",
    position: { x: 84, y: 47 },
    aiPath: "M84 47 C74 43 68 52 72 62 C74 68 69 72 62 75"
  },
  {
    id: 7,
    label: "Dancer 07",
    position: { x: 78, y: 84 },
    aiPath: "M78 84 C90 70 82 58 72 62 C65 66 65 76 73 79"
  }
];

export const beatMarkers: number[] = [24, 28, 32, 36, 40];

export const waveform: number[] = [
  24, 32, 18, 42, 28, 36, 22, 48, 30, 26, 44, 34, 20, 38, 46, 24, 31, 40,
  27, 35, 50, 29, 21, 37, 45, 33, 25, 41, 30, 23, 47, 36, 28, 39, 44, 32,
  19, 43, 26, 34, 49, 31, 22, 38, 46, 29, 24, 40, 35, 27, 42, 30, 21, 37
];
