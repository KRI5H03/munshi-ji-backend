// GST to pay, month by month. An estimate for the owner; the CA confirms the final amount.
//
// Credit for a month = what was carried in + the GST on that month's purchases. It is used in this order:
//   a. IGST credit pays IGST first. What is left is split equally between CGST and SGST; if one needs
//      less than its half, the rest goes to the other. An odd paisa goes to CGST.
//   b. CGST credit pays CGST, then IGST.
//   c. SGST credit pays SGST, then IGST.
//   d. CGST credit never pays SGST, and SGST credit never pays CGST.
// Unused credit goes to the next month, also into the next year.

export type Gst = { cgst: number; sgst: number; igst: number }; // whole paise

export const NO_GST: Readonly<Gst> = { cgst: 0, sgst: 0, igst: 0 };

export const gstTotal = (g: Gst): number => g.cgst + g.sgst + g.igst;

export type GstMonth = {
  collected: Gst; // on sales
  carriedIn: Gst; // credit from the month before
  purchase: Gst; // credit from this month's purchases
  used: Gst; // by the tax it PAID (not by the kind of credit): collected - used = cash
  cash: Gst;
  carried: Gst; // credit left for the next month, by the kind of credit
};

function assertGst(name: string, g: Gst): void {
  for (const [k, n] of Object.entries(g)) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(`gst-credit: ${name} ${k} must be whole paise >= 0, got ${n}.`);
  }
}

/** One month. */
export function settleGst(collected: Gst, purchase: Gst, carriedIn: Gst): GstMonth {
  assertGst("collected", collected);
  assertGst("purchase", purchase);
  assertGst("carried in", carriedIn);
  const credit: Gst = {
    cgst: carriedIn.cgst + purchase.cgst,
    sgst: carriedIn.sgst + purchase.sgst,
    igst: carriedIn.igst + purchase.igst,
  };
  const due: Gst = { cgst: collected.cgst, sgst: collected.sgst, igst: collected.igst };
  const pay = (from: keyof Gst, to: keyof Gst, atMost = Infinity) => {
    const n = Math.min(credit[from], due[to], atMost);
    credit[from] -= n;
    due[to] -= n;
  };
  // a.
  pay("igst", "igst");
  const half = Math.floor(credit.igst / 2);
  pay("igst", "cgst", credit.igst - half); // the odd paisa
  pay("igst", "sgst", half);
  pay("igst", "cgst"); // what SGST did not need
  pay("igst", "sgst"); // what CGST did not need
  // b.
  pay("cgst", "cgst");
  pay("cgst", "igst");
  // c.
  pay("sgst", "sgst");
  pay("sgst", "igst");
  return {
    collected,
    carriedIn,
    purchase,
    used: { cgst: collected.cgst - due.cgst, sgst: collected.sgst - due.sgst, igst: collected.igst - due.igst },
    cash: due,
    carried: credit,
  };
}

/** Months in order, the first starting from `opening`; each one carries its unused credit to the next. */
export function settleMonths<T extends { collected: Gst; purchase: Gst }>(months: T[], opening: Gst): (T & GstMonth)[] {
  let carriedIn = opening;
  return months.map((m) => {
    const done = settleGst(m.collected, m.purchase, carriedIn);
    carriedIn = done.carried;
    return { ...m, ...done };
  });
}
