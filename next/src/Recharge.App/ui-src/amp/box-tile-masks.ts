// N, E, S, W in bits 0..3, then NE, SE, SW, NW in bits 4..7.
// A diagonal only connects when both of its adjacent sides connect. The sheet
// follows the supplied tile numbering; tile 5 is rotated to fill the missing corner.
export const BOX_TILE_MASKS = [
  0, 38, 110, 76, 223, 191, 207, 63, 4, 55, 255, 205, 239, 127, 111, 159,
  5, 19, 155, 137, 143, 31, 95, 175, 1, 2, 10, 8, 79, 47, 15, 7,
  13, 6, 12, 78, 46, 23, 141, 14, 11, 3, 9, 139, 27, 39, 77
];
