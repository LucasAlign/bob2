/** SBRA launch policy. One credit represents at most one cent of Bob's
 * conservative provider/inspector commitment, not a cash balance or tokens.
 * Paid-seat allowance can be lowered by the trusted billing operator. */
export const CREDIT_MICROS=10_000;
export const MONTHLY_SEAT_CREDITS=300;
export const MONTHLY_SEAT_COMMITMENT_MICROS=CREDIT_MICROS*MONTHLY_SEAT_CREDITS;

export function creditsForCommitment(micros){
  if(!Number.isSafeInteger(micros)||micros<0)throw Error('Invalid provider commitment.');
  return Math.ceil(micros/CREDIT_MICROS);
}

