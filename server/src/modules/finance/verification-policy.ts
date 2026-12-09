import { Injectable } from '@nestjs/common';
import { type Place } from '../access/scope';

/**
 * Whether an entry must be VERIFIED before it can be approved (D1 workflow).
 *
 * Release 1 (approved 2026-12-07): verification is optional everywhere; approval accepts SUBMITTED or VERIFIED
 * entries. A future state-level setting (for example a per-state flag read from configuration or a settings table)
 * is added here only: the workflow asks this policy for the entry's place and, when it answers true, approval
 * accepts VERIFIED entries only. Nothing else in the workflow, the database rules or the API changes.
 */
@Injectable()
export class FinanceVerificationPolicy {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the place is the extension point for state rules
  requiresVerification(place: Place): Promise<boolean> {
    return Promise.resolve(false);
  }
}
