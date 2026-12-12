import {
  StaffRole,
  StockLocation,
  StockRequestStatus,
} from '../../generated/cnc-client';
import { QTY_MAX } from '../common/stock-qty';
import {
  isOpenRequest,
  issueProblem,
  requestLocationFor,
  statusAfterIssue,
} from './stock-request-rules';

describe('stock request rules', () => {
  describe('requestLocationFor (the demo request.create)', () => {
    it('sends a Kitchen user’s request to the Kitchen, whatever was sent', () => {
      expect(requestLocationFor(StaffRole.KITCHEN, undefined)).toBe(
        StockLocation.KITCHEN,
      );
      expect(requestLocationFor(StaffRole.KITCHEN, StockLocation.BAR)).toBe(
        StockLocation.KITCHEN,
      );
    });

    it('sends a Bartender’s and a Cashier’s request to the Bar', () => {
      expect(requestLocationFor(StaffRole.BARTENDER, undefined)).toBe(
        StockLocation.BAR,
      );
      expect(requestLocationFor(StaffRole.CASHIER, StockLocation.KITCHEN)).toBe(
        StockLocation.BAR,
      );
    });

    it('lets a manager choose the Kitchen or the Bar, and nothing else', () => {
      expect(requestLocationFor(StaffRole.MANAGER, StockLocation.KITCHEN)).toBe(
        StockLocation.KITCHEN,
      );
      expect(requestLocationFor(StaffRole.OWNER, StockLocation.BAR)).toBe(
        StockLocation.BAR,
      );
      expect(
        requestLocationFor(StaffRole.MANAGER, StockLocation.STORE),
      ).toBeNull();
      expect(requestLocationFor(StaffRole.MANAGER, undefined)).toBeNull();
    });
  });

  it('keeps Pending and Partially Issued requests open, and only those', () => {
    expect(isOpenRequest(StockRequestStatus.PENDING)).toBe(true);
    expect(isOpenRequest(StockRequestStatus.PARTIALLY_ISSUED)).toBe(true);
    expect(isOpenRequest(StockRequestStatus.ISSUED)).toBe(false);
    expect(isOpenRequest(StockRequestStatus.REJECTED)).toBe(false);
  });

  describe('issueProblem (the demo request.issue)', () => {
    const request = { qtyPacks: 3, issuedPacks: 1 };
    const rice = { pack: 'bag', factor: 50 };
    const sentence =
      'Enter a number of bags above zero, within the remaining request.';

    it.each([1, 2, 1.5, 0.25])(
      'accepts %p of the 2 bags still wanted (decimals: correction #3)',
      (qty) => {
        expect(issueProblem(qty, request, rice)).toBeNull();
      },
    );

    it.each([0, -1, 2.001, 1.2345, 3, '2', null, undefined])(
      'refuses %p with the pack named',
      (qty) => {
        expect(issueProblem(qty, request, rice)).toBe(sentence);
      },
    );

    it('issues exactly what is left after decimal issues', () => {
      // 0.1 + 0.2 is not 0.3 in JavaScript: the remainder is rounded.
      expect(
        issueProblem(0.7, { qtyPacks: 1, issuedPacks: 0.3 }, rice),
      ).toBeNull();
    });

    it('refuses packs whose units would pass QTY_MAX', () => {
      const huge = { qtyPacks: QTY_MAX, issuedPacks: 0 };

      expect(issueProblem(QTY_MAX, huge, { pack: 'crate', factor: 2 })).toBe(
        'Enter a number of crates above zero, within the remaining request.',
      );
    });
  });

  it('is Issued once every pack is sent, and Partially Issued before', () => {
    expect(statusAfterIssue(3, 3)).toBe(StockRequestStatus.ISSUED);
    expect(statusAfterIssue(3, 1)).toBe(StockRequestStatus.PARTIALLY_ISSUED);
  });
});
