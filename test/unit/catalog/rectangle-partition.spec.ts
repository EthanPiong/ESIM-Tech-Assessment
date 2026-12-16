import {
  compareScores,
  partitionGrid,
  type PartitionProblem,
  type Rectangle,
} from '../../../src/modules/catalog/grouping/rectangle-partition.js';

/** Builds a problem from a price grid; null marks a missing product. */
function problemFrom(
  prices: (number | null)[][],
  limits: {
    maxSize?: number;
    maxRatio?: number;
    minColumns?: number;
    mixedRow?: number;
  } = {},
): PartitionProblem {
  const {
    maxSize = Infinity,
    maxRatio = Infinity,
    minColumns = 1,
    mixedRow,
  } = limits;
  const cells = (rectangle: Rectangle) => {
    const values: (number | null)[] = [];
    for (let row = rectangle.rowStart; row <= rectangle.rowEnd; row++) {
      for (
        let column = rectangle.columnStart;
        column <= rectangle.columnEnd;
        column++
      ) {
        values.push(prices[row][column]);
      }
    }
    return values;
  };
  return {
    rowCount: prices.length,
    columnCount: prices[0].length,
    hasCell: (row, column) => prices[row][column] !== null,
    isAllowed: (rectangle) => {
      const values = cells(rectangle);
      if (values.some((value) => value === null)) return false;
      if (values.length > maxSize) return false;
      if (rectangle.columnEnd - rectangle.columnStart + 1 < minColumns)
        return false;
      const numbers = values as number[];
      return Math.max(...numbers) <= maxRatio * Math.min(...numbers);
    },
    isMixed: (rectangle) =>
      mixedRow !== undefined &&
      rectangle.rowStart < mixedRow &&
      rectangle.rowEnd >= mixedRow,
  };
}

describe('partitionGrid', () => {
  it('keeps a grid within limits as one rectangle', () => {
    const result = partitionGrid(
      problemFrom([
        [1, 2],
        [3, 4],
      ]),
    );
    expect(result.rectangles).toEqual([
      { rowStart: 0, rowEnd: 1, columnStart: 0, columnEnd: 1 },
    ]);
    expect(result.score).toEqual([0, 1, 0, 16]);
  });

  it('cuts days into segments when the price ratio is too wide', () => {
    const result = partitionGrid(
      problemFrom([[1, 2, 10, 20]], { maxRatio: 7 }),
    );
    expect(result.rectangles).toEqual([
      { rowStart: 0, rowEnd: 0, columnStart: 0, columnEnd: 1 },
      { rowStart: 0, rowEnd: 0, columnStart: 2, columnEnd: 3 },
    ]);
  });

  it('never builds a rectangle over a missing cell and leaves out what cannot fit', () => {
    const result = partitionGrid(
      problemFrom([[1, null, 2, 3]], { minColumns: 2 }),
    );
    expect(result.rectangles).toEqual([
      { rowStart: 0, rowEnd: 0, columnStart: 2, columnEnd: 3 },
    ]);
    expect(result.score[0]).toBe(1);
  });

  it('respects the size limit', () => {
    const result = partitionGrid(
      problemFrom(
        [
          [1, 1, 1, 1],
          [1, 1, 1, 1],
        ],
        { maxSize: 4 },
      ),
    );
    expect(result.rectangles).toHaveLength(2);
    expect(
      result.rectangles.every(
        (rectangle) =>
          rectangle.rowEnd - rectangle.rowStart < 2 ||
          rectangle.columnEnd - rectangle.columnStart < 2,
      ),
    ).toBe(true);
  });

  it('with equal listing counts, keeps the unlimited row apart', () => {
    // 3 rows x 2 columns, size 4: {row0,row1} + {row2} beats {row0} + {row1,row2}
    const result = partitionGrid(
      problemFrom(
        [
          [1, 1],
          [1, 1],
          [1, 1],
        ],
        { maxSize: 4, mixedRow: 2 },
      ),
    );
    expect(result.score.slice(0, 3)).toEqual([0, 2, 0]);
    expect(result.rectangles).toContainEqual({
      rowStart: 2,
      rowEnd: 2,
      columnStart: 0,
      columnEnd: 1,
    });
  });

  it('prefers fewer listings over keeping the unlimited row apart', () => {
    const result = partitionGrid(
      problemFrom(
        [
          [1, 1],
          [1, 1],
        ],
        { mixedRow: 1 },
      ),
    );
    expect(result.score.slice(0, 3)).toEqual([0, 1, 1]);
  });

  it('searches day bands first when that needs fewer listings', () => {
    // Each column is cheap or expensive as a whole: cut by columns, not rows
    const result = partitionGrid(
      problemFrom(
        [
          [1, 1, 50],
          [1, 1, 50],
        ],
        { maxRatio: 7 },
      ),
    );
    expect(result.score.slice(0, 2)).toEqual([0, 2]);
  });

  it('on a tie, the data-bands-first search wins: every data tier together, split by days', () => {
    // Only 2 cells fit a listing: 2 listings either way, same score.
    // Data bands first reads like the README: "1GB/2GB, 3 Days"
    const result = partitionGrid(
      problemFrom(
        [
          [1, 1],
          [1, 1],
        ],
        { maxSize: 2 },
      ),
    );
    expect(result.rectangles).toEqual([
      { rowStart: 0, rowEnd: 1, columnStart: 0, columnEnd: 0 },
      { rowStart: 0, rowEnd: 1, columnStart: 1, columnEnd: 1 },
    ]);
  });

  it('is deterministic', () => {
    const prices = [
      [1, 2, 3, 9, 12, 30],
      [2, 3, 4, 10, 14, 40],
    ];
    expect(partitionGrid(problemFrom(prices, { maxRatio: 7 }))).toEqual(
      partitionGrid(problemFrom(prices, { maxRatio: 7 })),
    );
  });
});

describe('compareScores', () => {
  it('compares field by field', () => {
    expect(compareScores([0, 2, 0, 0], [1, 1, 0, 0])).toBeLessThan(0);
    expect(compareScores([0, 2, 0, 0], [0, 1, 9, 9])).toBeGreaterThan(0);
    expect(compareScores([0, 1, 0, 8], [0, 1, 0, 8])).toBe(0);
  });
});
