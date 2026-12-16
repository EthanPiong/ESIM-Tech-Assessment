/** A block of grid cells: rows rowStart..rowEnd x columns columnStart..columnEnd, inclusive. */
export interface Rectangle {
  rowStart: number;
  rowEnd: number;
  columnStart: number;
  columnEnd: number;
}

export interface PartitionProblem {
  rowCount: number;
  columnCount: number;
  hasCell(row: number, column: number): boolean;
  /** May this rectangle become one listing? */
  isAllowed(rectangle: Rectangle): boolean;
  /** Does this rectangle mix tiers that should stay apart (unlimited with GB)? */
  isMixed(rectangle: Rectangle): boolean;
}

/**
 * Compared in order; lower is better on every field:
 * 1. products left out, 2. listings, 3. listings mixing unlimited with GB tiers,
 * 4. sum of squared listing sizes (more even sizes score lower).
 */
export type PartitionScore = [
  uncovered: number,
  listings: number,
  mixed: number,
  sizeSquares: number,
];

export interface Partition {
  rectangles: Rectangle[];
  score: PartitionScore;
}

const EMPTY_SCORE: PartitionScore = [0, 0, 0, 0];

export function compareScores(
  left: PartitionScore,
  right: PartitionScore,
): number {
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

function addScores(
  left: PartitionScore,
  right: PartitionScore,
): PartitionScore {
  return [
    left[0] + right[0],
    left[1] + right[1],
    left[2] + right[2],
    left[3] + right[3],
  ];
}

/**
 * Splits a grid (rows = data tiers, columns = day options) into rectangles.
 *
 * Search space: cut one axis into contiguous bands, then cut each band along
 * the other axis into contiguous segments; each segment is a listing or is
 * left out. Both orders (data bands first, day bands first) are searched.
 * Within that space the result is exactly optimal: scores add up across
 * bands and segments, so dynamic programming over prefixes finds the best.
 *
 * Contiguous ranges keep listings readable ("1GB/2GB/3GB, 4-12 Days") and,
 * since price rises with data and days, keep the price ratio as low as possible.
 */
export function partitionGrid(problem: PartitionProblem): Partition {
  const dataBandsFirst = solveBands(problem, 'rows');
  const dayBandsFirst = solveBands(problem, 'columns');
  // Ties keep data bands first: names then read "1GB/2GB/3GB, 4-12 Days"
  return compareScores(dayBandsFirst.score, dataBandsFirst.score) < 0
    ? dayBandsFirst
    : dataBandsFirst;
}

function solveBands(
  problem: PartitionProblem,
  bandAxis: 'rows' | 'columns',
): Partition {
  const outerCount =
    bandAxis === 'rows' ? problem.rowCount : problem.columnCount;
  const innerCount =
    bandAxis === 'rows' ? problem.columnCount : problem.rowCount;
  const toRectangle = (
    outerStart: number,
    outerEnd: number,
    innerStart: number,
    innerEnd: number,
  ): Rectangle =>
    bandAxis === 'rows'
      ? {
          rowStart: outerStart,
          rowEnd: outerEnd,
          columnStart: innerStart,
          columnEnd: innerEnd,
        }
      : {
          rowStart: innerStart,
          rowEnd: innerEnd,
          columnStart: outerStart,
          columnEnd: outerEnd,
        };
  const cellsInLine = (
    outerStart: number,
    outerEnd: number,
    inner: number,
  ): number => {
    let count = 0;
    for (let outer = outerStart; outer <= outerEnd; outer++) {
      const present =
        bandAxis === 'rows'
          ? problem.hasCell(outer, inner)
          : problem.hasCell(inner, outer);
      if (present) count++;
    }
    return count;
  };

  const solveBand = (outerStart: number, outerEnd: number): Partition => {
    // best[end] = best way to handle inner positions 0..end-1 of this band
    const best: Partition[] = [{ rectangles: [], score: EMPTY_SCORE }];
    for (let end = 1; end <= innerCount; end++) {
      const skipped = best[end - 1];
      let candidate: Partition = {
        rectangles: skipped.rectangles,
        score: addScores(skipped.score, [
          cellsInLine(outerStart, outerEnd, end - 1),
          0,
          0,
          0,
        ]),
      };
      for (let start = 0; start < end; start++) {
        const rectangle = toRectangle(outerStart, outerEnd, start, end - 1);
        if (!problem.isAllowed(rectangle)) continue;
        const size = (outerEnd - outerStart + 1) * (end - start);
        const score = addScores(best[start].score, [
          0,
          1,
          problem.isMixed(rectangle) ? 1 : 0,
          size * size,
        ]);
        if (compareScores(score, candidate.score) < 0) {
          candidate = {
            rectangles: [...best[start].rectangles, rectangle],
            score,
          };
        }
      }
      best.push(candidate);
    }
    return best[innerCount];
  };

  const best: Partition[] = [{ rectangles: [], score: EMPTY_SCORE }];
  for (let end = 1; end <= outerCount; end++) {
    let candidate: Partition | undefined;
    for (let start = 0; start < end; start++) {
      const band = solveBand(start, end - 1);
      const score = addScores(best[start].score, band.score);
      if (!candidate || compareScores(score, candidate.score) < 0) {
        candidate = {
          rectangles: [...best[start].rectangles, ...band.rectangles],
          score,
        };
      }
    }
    best.push(candidate as Partition);
  }
  return best[outerCount];
}
