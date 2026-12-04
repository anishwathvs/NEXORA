import { settledOutcome, validateMilestonePlan } from './milestone-rules.js';

const terms = { amount: '1000', deadlineDays: 30, requiredApprovals: 2 };
const plan = [
  { title: 'A', amount: '600', deadlineDays: 30, requiredApprovals: 1 },
  { title: 'B', amount: '400', deadlineDays: 10, requiredApprovals: 2 },
];

describe('validateMilestonePlan', () => {
  it('accepts a plan that adds up and matches the commitment terms', () => {
    expect(validateMilestonePlan(plan, terms)).toEqual([]);
    expect(
      validateMilestonePlan(
        [
          {
            title: 'x',
            amount: '0.000000000000000001',
            deadlineDays: 1,
            requiredApprovals: 1,
          },
        ],
        {
          amount: '0.000000000000000001',
          deadlineDays: 1,
          requiredApprovals: 1,
        },
      ),
    ).toEqual([]);
  });

  it('rejects incorrect allocations exactly, without float rounding', () => {
    expect(
      validateMilestonePlan(
        [
          { ...plan[0], amount: '0.1' },
          { ...plan[1], amount: '999.8' },
        ],
        terms,
      ),
    ).toEqual([
      'milestone allocations add up to 999.9, not the commitment amount 1000',
    ]);
    expect(
      validateMilestonePlan(
        [
          { ...plan[0], amount: '0.1' },
          { ...plan[1], amount: '0.2' },
        ],
        { ...terms, amount: '0.3' },
      ),
    ).toEqual([]);
  });

  it('rejects empty, oversized and out-of-range plans', () => {
    expect(validateMilestonePlan([], terms)).toEqual([
      'a commitment has between 1 and 10 milestones',
    ]);
    expect(
      validateMilestonePlan(
        Array.from({ length: 11 }, () => ({ ...plan[0], amount: '1' })),
        terms,
      ),
    ).toEqual(['a commitment has between 1 and 10 milestones']);
    expect(
      validateMilestonePlan(
        [plan[0], { ...plan[1], deadlineDays: 366, requiredApprovals: 0 }],
        terms,
      ),
    ).toEqual(
      expect.arrayContaining([
        'milestone 2: deadlineDays must be an integer between 1 and 365',
        'milestone 2: requiredApprovals must be an integer between 1 and 10',
      ]),
    );
  });

  it('requires the commitment deadline and threshold to be the plan maximum', () => {
    expect(validateMilestonePlan(plan, { ...terms, deadlineDays: 10 })).toEqual(
      ['deadlineDays must equal the longest milestone deadline (30)'],
    );
    expect(
      validateMilestonePlan(plan, { ...terms, requiredApprovals: 1 }),
    ).toEqual([
      'requiredApprovals must equal the highest milestone threshold (2)',
    ]);
  });
});

describe('settledOutcome', () => {
  it('is OPEN while any milestone is pending or open', () => {
    expect(settledOutcome(['RELEASED', 'OPEN'])).toBe('OPEN');
    expect(settledOutcome(['PENDING'])).toBe('OPEN');
  });
  it('is EXECUTED once all settled with a release, EXPIRED without one', () => {
    expect(settledOutcome(['RELEASED', 'EXPIRED'])).toBe('EXECUTED');
    expect(settledOutcome(['EXPIRED', 'EXPIRED'])).toBe('EXPIRED');
  });
});
