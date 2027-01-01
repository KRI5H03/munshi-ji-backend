# Munshi Ji — API Contract

Base URL (local): `http://localhost:4000/api`

Everything below is taken from the code in `src/routes`, `src/controllers`
and `src/validators`. If code and this file disagree, the code wins — fix
this file.

---

## 1. Rules that apply everywhere

### Money is always integer paise
| Shown to the user | Sent / received by the API |
|---|---|
| ₹850.00 | `85000` |
| ₹8,033.00 | `803300` |
| −₹0.16 round off | `-16` |

Never send rupees or decimals. The frontend converts on input
(₹ → paise) and on display (paise → ₹, Indian grouping: `8,033.00`).

### Discounts are milli-percent
`10%` → `10000` · `4.762%` → `4762` · max 2 discounts per bill, applied
one after the other (stacked).

### GST rate is basis points
`500` = 5% · `1800` = 18%

### Dates
`"YYYY-MM-DD"` strings, e.g. `"2026-11-16"`. Every date field (sales,
purchases, payments) must be a real day: `2026-02-30` or `2026-13-01` →
`400 VALIDATION_FAILED` "Not a real date. Check the day and month." Timestamps (`createdAt`,
`updatedAt`, `deletedAt`) are ISO strings in UTC.

### Lists are paged
Every list (`/sales`, `/purchases`, `/contacts`, `/items`, the party page)
takes `?page=1&pageSize=20` (page from 1; pageSize default 20, max 100,
bigger is capped) and `?q=` (the search box; the older `?search=` still
works, ≤ 100 chars, `%` and `_` match as typed). Search, filters and sort
run on the server over **every** row; the answer is one page plus
`"page"`, `"pageSize"` and `"total"` (rows matching, over all pages).
Bad values: `400 INVALID_PAGING`, `400 INVALID_SORT`, `400 SEARCH_TOO_LONG`.

### Headers
| Header | When |
|---|---|
| `Content-Type: application/json` | every request with a body |
| `Authorization: Bearer <token>` | every route except register / login |
| `X-Business-Id: <business uuid>` | every route marked **Firm** below |

The token comes from login/register and lasts **7 days**, or until the password is changed. It identifies the
**user** only; the firm is picked per request with `X-Business-Id`.

### Error shape (every error)
```json
{ "error": { "code": "SOME_CODE", "message": "Human readable.", "details": "…optional…" } }
```

| Status | `code` | Meaning | Frontend should |
|---|---|---|---|
| 400 | `VALIDATION_FAILED` | body failed checks; `details` is `[{ field, message }]` | show each message under its field |
| 400 | other codes (see each route) | business rule broken | show `message` |
| 401 | `UNAUTHENTICATED` | no / bad / expired token | go to login |
| 400 | `BUSINESS_REQUIRED` | `X-Business-Id` missing or not a UUID | go to firm picker |
| 403 | `FORBIDDEN` | not your firm, or staff doing an owner-only action | show `message` |
| 404 | `*_NOT_FOUND` / `NOT_FOUND` | record or route does not exist | show `message` |
| 429 | `TOO_MANY_TRIES` | too many wrong "current password" tries | show `message` |
| 409 | `ALREADY_EXISTS` | duplicate (email, GSTIN, design no.) | show "already exists" |
| 409 | `INSUFFICIENT_STOCK` | not enough stock for a bill or a stock removal | show `message` |
| 409 | `ALREADY_CANCELLED` | bill was cancelled before | show `message` |
| 409 | `DUPLICATE_SUPPLIER_BILL` | same supplier bill number entered twice | show `message` |
| 409 | `PURCHASE_PAID` / `ALREADY_PAID` | purchase has an active payment | show `message` |
| 500 | `INTERNAL` | bug | show "Something went wrong" |

Example `VALIDATION_FAILED`:
```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Some fields are invalid.",
    "details": [{ "field": "phone", "message": "Phone must be 10 digits" }]
  }
}
```

### Legend
- **Auth** = needs `Authorization`
- **Firm** = needs `Authorization` + `X-Business-Id`
- **Owner** = Firm + the user's role in that firm must be `owner`

---

## 2. Health

### `GET /health` (no `/api` prefix)
→ `200 { "state": "ok", "server": "Online" }`

---

## 3. Auth

### `POST /api/auth/register` — public (only when `ALLOW_REGISTER=true`)
Otherwise → `403 REGISTER_DISABLED` "Sign-up is closed." Production keeps it off.

Creates a user, their first firm, and makes them its owner.

| Field | Type | Rule |
|---|---|---|
| `name` | string | 1–100 |
| `email` | string | valid email (stored lowercase) |
| `password` | string | 8–72 |
| `businessName` | string | 1–200 |
| `gstin` | string | valid GSTIN (uppercased); first 2 digits = state |
| `address` | string | 1–500 |

→ `201 { "userId": "uuid", "businessId": "uuid", "token": "jwt" }`

Errors: `400 VALIDATION_FAILED`, `400 INVALID_GSTIN` (bad state code),
`409 ALREADY_EXISTS` (email or GSTIN taken).

### `POST /api/auth/login` — public
| Field | Type |
|---|---|
| `email` | string |
| `password` | string |

→ `200`
```json
{
  "token": "jwt",
  "userId": "uuid",
  "businesses": [
    { "id": "uuid", "name": "BHOLA COLLECTION", "role": "owner", "isDefault": true }
  ]
}
```
If `businesses` has one entry, select it automatically; otherwise show a
firm picker. Store the chosen `id` and send it as `X-Business-Id`.

Errors: `401 INVALID_CREDENTIALS` "Email or password is wrong." (same for
unknown email and wrong password, on purpose).

### `POST /api/auth/change-password` — Auth
| Field | Rule |
|---|---|
| `currentPassword` | the password now |
| `newPassword` | 8–72, the same rule as register |

→ `200 { "token": "jwt" }`. Store this token: every older token of the user
stops working at once (other devices get `401` and go to login).

Errors: `400 WRONG_PASSWORD` (with the tries left), `429 TOO_MANY_TRIES` (5 wrong
tries in a row, then a 15-minute wait, even for the right password),
`400 VALIDATION_FAILED`. Passwords are never logged or returned.

### `GET /api/auth/me` — Auth
→ `200 { "userId": "uuid" }` · use it on app start to check the token.

---

## 4. Firm (business)

### `POST /api/businesses` — Auth (no `X-Business-Id` needed)
Adds another firm for the logged-in user, who becomes its owner. Not the
default firm. After this, call login again (or reload firms) so the firm
picker shows it.

| Field | Type | Rule |
|---|---|---|
| `name` | string | 1–200 chars |
| `gstin` | string | valid GSTIN; state code comes from its first 2 digits; cannot be changed later |
| `address` | string | 1–500 chars |

→ `201 { "business": Business }`

Errors: `400 VALIDATION_FAILED`, `400 INVALID_GSTIN`, `401 UNAUTHENTICATED`,
`409 ALREADY_EXISTS` (GSTIN already used).

### `GET /api/businesses/current` — Firm
→ `200 { "businessId": "uuid", "role": "owner" | "staff" }`

### `GET /api/businesses/profile` — Firm
→ `200 { "business": Business }`

```ts
type Business = {
  id: string; name: string;
  gstin: string;            // 15 chars, cannot be changed
  stateCode: string;        // "09", cannot be changed
  address: string;
  phone: string | null; pan: string | null;
  msmeUdhyamNo: string | null; branchAddress: string | null;
  jurisdiction: string | null;
  bankName: string | null; bankAccountNo: string | null;
  ifsc: string | null; bankBranch: string | null;
  termsText: string | null;
  createdAt: string; updatedAt: string;
};
```

### `PATCH /api/businesses/profile` — Owner
Send only the fields that change (at least one).

| Field | Rule |
|---|---|
| `name` | 1–200 |
| `address` | 1–500 |
| `phone` | 10 digits |
| `pan` | `ABCDE1234F` (uppercased) |
| `msmeUdhyamNo` | ≤ 30 (uppercased) |
| `branchAddress` | ≤ 500 |
| `jurisdiction` | ≤ 100 |
| `trackStock` | true/false. OFF: bills save with no stock check and no stock change |
| `termsText` | ≤ 2000 |

→ `200 { "business": Business }`

Errors: `400 VALIDATION_FAILED` ("Nothing to update." if empty),
`403 FORBIDDEN` "Only the owner can edit business details."
`gstin` / `stateCode` in the body are ignored (stripped).

The bank fields of the profile are read-only here: they copy the bank that
prints on bills (below).

### `/api/businesses/banks` — the firm's banks
`GET` (staff too) → `200 { "banks": Bank[] }`, the one that prints on bills first.
`Bank = { id, name, branch, accountNo, ifsc, printOnBills }`.
- `POST` (owner) `{ name, branch?, accountNo?, ifsc?, printOnBills?: true }` → `201 { "bank" }`. The first bank prints on bills by itself.
- `PATCH /:id` (owner), same fields, all optional. `printOnBills: true` moves printing to this bank.
- `DELETE /:id` (owner) → `204`. Old payments keep its name. `409 BANK_PRINTS_ON_BILLS` while another bank exists.

### `/api/businesses/gst-opening` — Owner
GST credit the firm already had on the 1st of a month. "GST to pay" (section 10) starts from it.
- `GET` → `200 { "opening": { "month": "2026-04", "cgst": 10000, "sgst": 10000, "igst": 0 } | null }`
- `PUT`, the same four fields (paise ≥ 0) → `200 { "opening" }`. Sets or corrects it. `400 FUTURE_DATE` for a month after this one.
- `DELETE` → `204`. Removes it.

Every change is in the audit log with the old and new figures. Staff get `403 FORBIDDEN`.

---

## 5. Contacts (customers / suppliers)

```ts
type Contact = {
  id: string; businessId: string;
  name: string;
  contactType: "customer" | "supplier" | "both";
  city: string;
  address: string | null;
  stateCode: string;        // "09"
  gstin: string | null; pan: string | null;
  phone: string | null;
  deletedAt: string | null; createdAt: string; updatedAt: string;
};
```

### `POST /api/contacts` — Firm
| Field | Required | Rule |
|---|---|---|
| `name` | yes | 1–200 |
| `contactType` | yes | `customer` / `supplier` / `both` |
| `city` | yes | 1–100 |
| `address` | no | ≤ 500 |
| `gstin` | one of these two | valid GSTIN (uppercased) |
| `stateCode` | one of these two | 2 digits |
| `pan` | no | valid PAN |
| `phone` | no | 10 digits |

If `gstin` is given, the state code is taken from it. If both are given they
must match.

→ `201 Contact` ⚠️ **not wrapped** — the contact object is the whole body
(every other route wraps it as `{ "contact": … }`).

Errors: `400 VALIDATION_FAILED` ("Give either a GSTIN or a state code."),
`400 STATE_MISMATCH`, `400 INVALID_STATE`, `409 ALREADY_EXISTS` (same GSTIN
already saved in this firm).

### `GET /api/contacts?q=&type=all|customers|suppliers&sort=&page=&pageSize=` — Firm
`q` (optional, ≤ 100) matches **name or city**, case-insensitive.
`type`: `customers` = customer + both, `suppliers` = supplier + both.
Paged, deleted contacts hidden.
`sort` (over every party, not one page; ties go A–Z):
`name` (default), `bills` (most active bills dated this month, India time),
`owes_us` (owes us most), `we_owe` (we owe most). For `bills`, `type=customers`
counts sale bills, `suppliers` counts purchases, `all` counts both, and each row
also has `billsThisMonth`.

→ `200 { "contacts": Contact[], "page": 1, "pageSize": 20, "total": 120 }`
(empty list = `[]`, not an error)

Errors: `400 SEARCH_TOO_LONG`, `400 INVALID_FILTER`, `400 INVALID_SORT`, `400 INVALID_PAGING`.

### `GET /api/contacts/:id` — Firm
→ `200 { "contact": Contact, "usage": { "saleBills": 12, "purchaseBills": 0,
"payments": 3, "owesYou": 5292000, "youOwe": 0, "inUse": true } }`
(active bills and payments only; `inUse` = Delete is refused)

Errors: `400 INVALID_ID`, `404 CONTACT_NOT_FOUND` (also for another firm's
or a deleted contact).

### `PATCH /api/contacts/:id` — Firm
Same fields as create, all optional, at least one. Fields not sent stay as
they are. (A field cannot be cleared back to empty yet.)

→ `200 { "contact": Contact }`

Errors: as GET, plus `400 VALIDATION_FAILED`, `400 STATE_MISMATCH`,
`400 INVALID_STATE`, `409 ALREADY_EXISTS`.

`409 PARTY_TYPE_IN_USE`: the new type would hide a side that still has active
bills, payments or an opening balance. Show `message` ("Can't change RAMU to
Customer: it still has 2 purchase bills as a supplier, which would be hidden.
Choose Both instead."). Cancelled bills and payments do not count.

### `DELETE /api/contacts/:id` — Firm
Soft delete — old bills keep their copy of the details. Refused while the
party has any active sale bill, purchase bill or payment (cancelled ones do
not count).

→ `204` (no body)

Errors: `400 INVALID_ID`, `404 CONTACT_NOT_FOUND`, `409 CONTACT_IN_USE`
("VISHAL has 12 bills and owes ₹52,920 — can't delete.").

---

## 6. Items

```ts
type Item = {
  id: string; businessId: string;
  description: string;      // "KURTA PAJAMA"
  hsnCode: string;          // "62114290"
  designNo: string | null;  // "BC-101", unique per firm (case-insensitive); null = none
  unit: string;             // "PCS"
  stockQty: number;         // pieces, never negative
  deletedAt: string | null; createdAt: string; updatedAt: string;
};
```

### `POST /api/items` — Firm
| Field | Required | Rule |
|---|---|---|
| `description` | yes | 1–200 |
| `hsnCode` | yes | 4–8 digits |
| `designNo` | no | ≤ 50; blank or `null` = none. Used ones stay unique |
| `unit` | yes | 1–10 (uppercased) |
| `openingStock` | no | whole number 0–1,000,000, default 0 |

→ `201 { "item": Item }`

Errors: `400 VALIDATION_FAILED`, `409 ALREADY_EXISTS` (design no. taken).

### `GET /api/items?q=&page=&pageSize=` — Firm
`q` matches **description or design no.** Sorted A–Z by description, paged.

→ `200 { "items": Item[], "page": 1, "pageSize": 20, "total": 55 }`

### `GET /api/items/:id` — Firm
→ `200 { "item": Item }` · Errors: `400 INVALID_ID`, `404 ITEM_NOT_FOUND`.

### `PATCH /api/items/:id` — Firm
`description`, `hsnCode`, `designNo`, `unit` — optional, at least one.
**Stock cannot be edited here**; use `POST /api/items/:id/adjust`.
`stockQty` in the body is ignored.

→ `200 { "item": Item }`

### `POST /api/items/:id/adjust` — Firm
Add or remove stock by hand (new goods arrived, damaged, counted wrong).
Every change is saved as a stock movement and in the audit log.

| Field | Type | Rule |
|---|---|---|
| `change` | integer | pieces to add (`50`) or remove (`-3`); not 0; −1,000,000 to 1,000,000 |
| `note` | string | required, 1–200 chars ("New stock from Surat") |

→ `200 { "item": Item }` (with the new `stockQty`)

Errors: `400 VALIDATION_FAILED`, `400 INVALID_ID`, `404 ITEM_NOT_FOUND`,
`409 INSUFFICIENT_STOCK` ("Only 22 left of BC-101." — stock cannot go below 0).

### `DELETE /api/items/:id` — Firm
Soft delete. → `204`

---

## 7. Sale bills

### `POST /api/sales` — Firm
Saves the whole bill in one transaction: number, lines, GST, stock, ledger,
audit. Either everything is saved or nothing is.

| Field | Required | Rule |
|---|---|---|
| `date` | yes | `YYYY-MM-DD` — decides the financial year and GST rule |
| `billedToContactId` | yes | uuid; contact must be `customer` or `both` |
| `shippedToContactId` | no | uuid |
| `lines` | yes | 1–50 lines |
| `lines[].itemId` | yes | uuid |
| `lines[].qty` | yes | whole number 1–100,000 |
| `lines[].rate` | yes | **paise per piece**, 0–100,000,000 |
| `discounts` | no | 0–2 milli-percent values, default `[]` |
| `grRrNo` | no | ≤ 50 |
| `transport` | no | ≤ 100 |
| `vehicleNo` | no | ≤ 20 (uppercased) |
| `station` | no | ≤ 100 |
| `saveKey` | no | uuid, made once per bill form (see below) |

Example:
```json
{
  "date": "2026-11-16",
  "billedToContactId": "93697418-1ff3-4293-9ff5-4c69e80f1868",
  "lines": [{ "itemId": "9f81af99-f279-4333-9c76-9f457de778e8", "qty": 10, "rate": 85000 }],
  "discounts": [10000]
}
```

→ `201 { "invoice": Invoice }` — e.g. `invoiceNo "1/2026-27"`,
`grandTotal 803300` (₹8,033.00).

**The server calculates every amount.** The frontend may show a live
preview, but the saved bill is always the server's numbers.

Errors:
| Code | When |
|---|---|
| `400 VALIDATION_FAILED` | bad body |
| `400 NOT_A_CUSTOMER` | billed-to is a supplier |
| `400 ITEM_NOT_FOUND` | an item is missing or deleted |
| `400 INSUFFICIENT_STOCK` | "Only 40 left of BC-101." |
| `400 INVALID_ID` / `404 CONTACT_NOT_FOUND` | bad contact |

| `409 BILL_ALREADY_SAVED` | this `saveKey` already saved a bill, and the details sent now are different |

A failed bill does **not** use up a bill number.

**One form, one bill.** Send `saveKey`, a UUID made once per bill form. The same
form sent again (a key pressed twice, a reply that got lost) gives back the bill
already saved, and saves nothing new.

```ts
type Invoice = {
  id: string; businessId: string;
  docType: "sale"; fy: string;            // "2026-27"
  serial: number; invoiceNo: string;      // 1, "1/2026-27"
  supplierInvoiceNo: null;
  date: string; status: "active" | "cancelled";
  cancelledAt: string | null; cancelledBy: string | null; cancelReason: string | null;
  refInvoiceId: null; noteReason: null;
  // billed-to snapshot (copied at billing time; never changes later)
  billedToContactId: string; billedToName: string; billedToAddress: string | null;
  billedToGstin: string | null; billedToPan: string | null;
  billedToPhone: string | null;
  billedToStateCode: string;
  // shipped-to snapshot (all null if not sent)
  shippedToContactId: string | null; shippedToName: string | null;
  shippedToAddress: string | null; shippedToGstin: string | null;
  shippedToPan: string | null;
  shippedToPhone: string | null; shippedToStateCode: string | null;
  placeOfSupply: string; reverseCharge: boolean;
  grRrNo: string | null; transport: string | null;
  vehicleNo: string | null; station: string | null;
  shippingCost: number; transportType: string | null;
  discounts: { seq: number; percentMilli: number; amount: number }[];
  // all paise
  gross: number; discountTotal: number; taxable: number;
  cgst: number; sgst: number; igst: number;
  roundOff: number;                        // can be negative
  grandTotal: number;
  createdBy: string; createdAt: string; updatedAt: string;
};
```

Same state as the firm → `cgst` + `sgst` (equal), `igst = 0`.
Different state → `igst` only.

### `GET /api/sales?q=&sort=newest|oldest&page=&pageSize=` — Firm
`q` matches **customer name or bill number**. Newest first by default
(`sort=oldest` flips it), paged. Light rows only, for the bill list:

→ `200`
```json
{
  "sales": [
    { "id": "uuid", "invoiceNo": "2/2026-27", "date": "2026-11-16",
      "billedToContactId": "uuid", "billedToName": "VISHAL GARMENTS",
      "grandTotal": 89300, "status": "active" }
  ],
  "page": 1, "pageSize": 20, "total": 5653
}
```

### `GET /api/sales/day?date=YYYY-MM-DD` — Firm
Bills today / Sales today: active sale bills on that date, over every bill.
→ `200 { "count": 3, "total": 400000 }`. Error: `400 INVALID_DATE` (not YYYY-MM-DD, or not a real day like 2026-02-30).

### `GET /api/sales/last-rates?customerId=&itemIds=a,b` — Firm
What this customer last paid for each item (1 to 50 ids): the newest **active**
sale bill with the item, by bill date, then by time saved. If the item is on that
bill twice, the lower line counts. An item never bought is left out.
→ `200 { "rates": [{ "itemId": "uuid", "rate": 85000, "date": "2026-12-10" }] }`.
Error: `400 INVALID_ID`.

### `GET /api/sales/:id` — Firm
Everything needed to show or print one bill.

→ `200`
```json
{ "invoice": Invoice, "lines": InvoiceLine[], "taxSummary": TaxRow[] }
```
```ts
type InvoiceLine = {
  id: string; businessId: string; invoiceId: string;
  lineNo: number;                 // 1, 2, 3… in print order
  itemId: string;
  description: string; hsnCode: string; designNo: string | null; unit: string; // snapshot
  qty: number;
  rate: number;                   // paise per piece
  gross: number;                  // qty × rate
  discountAlloc: number;          // this line's share of the bill discount
  taxable: number;                // gross − discountAlloc
  gstRateBp: number;              // 500 or 1800
  createdAt: string;
};
type TaxRow = {                   // the HSN table on the bill
  id: string; businessId: string; invoiceId: string;
  hsnCode: string; gstRateBp: number;
  taxable: number; cgst: number; sgst: number; igst: number;
  createdAt: string;
};
```

Errors: `400 INVALID_ID`, `404 INVOICE_NOT_FOUND`.

For the printed bill also call `GET /api/businesses/profile` (firm header,
bank, terms). Amount in words: use the same Indian grouping as
`src/core/amountInWords.ts`.

### `POST /api/sales/:id/cancel` — Owner
Cancels a bill. The bill **stays** in the list with `status: "cancelled"`
and keeps its number (numbers never get reused, no gaps). In one
transaction: stock goes back for every line, the customer's ledger gets
a matching credit, and the audit log records who cancelled and why.

| Field | Type | Rule |
|---|---|---|
| `reason` | string | required, 1–200 chars ("Wrong party") |

→ `200 { "invoice": Invoice }` (with `status: "cancelled"`, `cancelledAt`,
`cancelledBy`, `cancelReason`)

Errors: `400 VALIDATION_FAILED`, `400 INVALID_ID`, `403 FORBIDDEN` (staff),
`404 INVOICE_NOT_FOUND`, `409 ALREADY_CANCELLED`.

**Frontend:** show cancelled bills in the list with a "CANCELLED" badge and
leave them out of "Sales today". A cancelled bill still prints, with a
large "CANCELLED" mark. Ask for the reason in an in-page dialog first.

---

## 8. Purchase bills

A bill **from a supplier**. Entered like a sale bill; its main job is the
**supplier ledger**. It has no number of ours: `serial` and `invoiceNo`
are `null`, and the supplier's own bill number is stored in
`supplierInvoiceNo`. The supplier is saved in the `billedTo*` fields
(snapshot, same as a sale's customer). The bill header is the same
`Invoice` type as sales, with `docType: "purchase"`. Lines live in their
own table (`purchase_lines`), so their shape differs from sale lines.

### Line kinds
Each line is **one** of two kinds. Both can be on one bill.

**(a) Item line** — `kind: "item"` (traders). An existing item, as on sale
bills. Description, HSN and unit come from the item. Stock goes **up**.

| Field | Required | Rule |
|---|---|---|
| `kind` | yes | `"item"` |
| `itemId` | yes | uuid, item must exist and not be deleted |
| `qtyMilli` | yes | qty × 1000, **whole pieces only**: 12 pcs = `12000`; 1–100,000 pcs |
| `rate` | yes | paise per piece, 0–₹10,00,000 |
| `gstRateBp` | no | GST slab (below). Missing → the garment rule (per-piece value after discount) |

**(b) Raw-material line** — `kind: "free"` (manufacturers). No item, **no stock**.

| Field | Required | Rule |
|---|---|---|
| `kind` | yes | `"free"` |
| `description` | yes | 1–200, trimmed |
| `hsnCode` | yes | 4–8 digits |
| `qtyMilli` | yes | qty × 1000, up to 3 decimals: 45.5 MTR = `45500`, 0.001 = `1`; max 1,00,000 |
| `unit` | yes | free text, 1–10, uppercased (`MTR`, `KG`, `PCS`, `DOZ`, `GROSS`, `ROLL`…) |
| `rate` | yes | paise per unit |
| `gstRateBp` | yes | GST slab (below) |

**GST slab** (`gstRateBp`, basis points): one of `0`, `500`, `1200`,
`1800`, `2800`, `4000` (0, 5, 12, 18, 28, 40%). It is copied from the
supplier's bill; the value sent always wins. **Supplier with no GSTIN →
every line is forced to `0`**, whatever was sent.

**Line math:** `gross` = round half-up(`qtyMilli` × `rate` ÷ 1000).
Example: 45.5 MTR × ₹120.50 → `45500 × 12050 ÷ 1000` = `548275` (₹5,482.75).
Discounts are spread over lines by gross, then GST per line, HSN tax
table and round-off to the rupee — all the same as sales.

### `POST /api/purchases` — Firm
Saves everything in one transaction: bill, lines, GST, stock **up** (item
lines only), ledger **credit** (we owe the supplier), audit.

| Field | Required | Rule |
|---|---|---|
| `date` | yes | `YYYY-MM-DD` |
| `supplierContactId` | yes | uuid; contact must be `supplier` or `both` |
| `supplierInvoiceNo` | yes | 1–50, trimmed and uppercased (`" sv/42 "` → `"SV/42"`) |
| `lines` | yes | 1–50 lines, item and/or raw-material (above) |
| `discounts` | no | 0–2 milli-percent values, default `[]` |
| `shippingCost` | no | paise, whole number ≥ 0, default `0` |
| `transportType` | no | ≤ 50 |
| `grRrNo` | no | ≤ 50 |
| `transport` | no | ≤ 100 |
| `vehicleNo` | no | ≤ 20 (uppercased) |
| `station` | no | ≤ 100 |

```json
{
  "date": "2026-11-18",
  "supplierContactId": "uuid",
  "supplierInvoiceNo": "AT-1",
  "lines": [
    { "kind": "item", "itemId": "uuid", "qtyMilli": 10000, "rate": 85000 },
    { "kind": "free", "description": "Cotton fabric", "hsnCode": "5208",
      "qtyMilli": 45500, "unit": "MTR", "rate": 12050, "gstRateBp": 1200 }
  ]
}
```

Supplier's state ≠ firm's state → `igst`; same state → `cgst` + `sgst`.
`placeOfSupply` = the firm's state code.

⚠️ `shippingCost` and `transportType` are **stored only**. Shipping is
**not** added to taxable value, GST or `grandTotal`. Show it on the bill
as a separate line.

Example (both in UP): 10 pcs × ₹850 (rule → 5%) + 45.5 MTR × ₹120.50 @ 12%:
taxable `1398275`, `cgst 54147`, `sgst 54147`, `roundOff 31`,
`grandTotal 1506600` (₹15,066).

→ `201 { "invoice": Invoice }`

Errors:
| Code | When |
|---|---|
| `400 VALIDATION_FAILED` | bad body (e.g. item qty not whole, GST not a slab, raw-material line without HSN) |
| `400 NOT_A_SUPPLIER` | contact is a customer |
| `400 ITEM_NOT_FOUND` | an item is missing or deleted |
| `400 INVALID_ID` / `404 CONTACT_NOT_FOUND` | bad contact |
| `409 DUPLICATE_SUPPLIER_BILL` | "Bill SV-1 from SURAT FABRICS is already entered." |

The same supplier bill number can be used again **only after** the earlier
bill with that number was cancelled.

### `GET /api/purchases?q=&sort=newest|oldest&page=&pageSize=` — Firm
`q` (≤ 100) matches **supplier name or supplier bill no.**
Newest first by default, paged.
`state`: `paid` (has an active payment, or is ₹0), `unpaid` or `cancelled`.

→ `200`
```json
{
  "purchases": [
    { "id": "uuid", "supplierInvoiceNo": "SV-1", "date": "2026-11-16",
      "billedToContactId": "uuid", "billedToName": "SURAT FABRICS",
      "grandTotal": 8925000, "status": "active", "state": "paid" }
  ],
  "page": 1, "pageSize": 20, "total": 3
}
```

Error: `400 SEARCH_TOO_LONG`.

### `GET /api/purchases/:id` — Firm
→ `200 { "invoice": Invoice, "lines": PurchaseLine[], "taxSummary": TaxRow[] }`

```json
{
  "id": "uuid", "lineNo": 2, "itemId": null, "description": "Cotton fabric",
  "hsnCode": "5208", "designNo": null, "unit": "MTR", "qtyMilli": 45500,
  "rate": 12050, "gross": 548275, "discountAlloc": 0, "taxable": 548275,
  "gstRateBp": 1200
}
```
`itemId` and `designNo` are `null` on raw-material lines. Show qty as
`qtyMilli / 1000`.

Errors: `400 INVALID_ID`, `404 INVOICE_NOT_FOUND` (also for a sale's id).

### `POST /api/purchases/:id/cancel` — Owner
| Field | Type | Rule |
|---|---|---|
| `reason` | string | required, 1–200 chars |

In one transaction: stock goes back **down** for every **item** line
(raw-material lines have no stock, so nothing to undo), the supplier's
ledger gets a matching **debit**, status becomes `cancelled`, audit log
records who and why. If any item now has less stock than this bill added
(some was already sold), **nothing** is cancelled.

With **Track stock** OFF it is never refused for stock: it takes back what is
left, stops at 0, and writes `stockShortfall` in the audit log. A bill (sale or
purchase) saved while OFF moved no stock, so cancelling it changes none;
`GET /sales/:id` and `GET /purchases/:id` say so with `stockMoved: false`.

→ `200 { "invoice": Invoice }`

Errors: `400 VALIDATION_FAILED`, `400 INVALID_ID`, `403 FORBIDDEN` (staff),
`404 INVOICE_NOT_FOUND`, `409 ALREADY_CANCELLED`,
`409 INSUFFICIENT_STOCK` ("Cannot cancel: only 40 of BC-101 left, but this
bill added 100."), `409 PURCHASE_PAID` (bill has an active payment: the
owner cancels the payment first).

### `POST /api/purchases/:id/pay` — Firm (staff or owner)
"Mark as paid". Pays the **whole** bill; one active payment per bill.

| Field | Type | Rule |
|---|---|---|
| `date` | string | `YYYY-MM-DD`, not before the bill date, not in the future (India time) |
| `mode` | string | `cash` \| `upi` \| `bank` \| `cheque` |
| `note` | string | optional, max 200 |

In one transaction (purchase row locked, same lock as cancel): payment row
(`direction: "paid"`, `amount` = bill total), supplier ledger **debit**
(`payment_paid`), audit.

→ `201 { "payment": Payment }`

Errors: `400 FUTURE_DATE`, `400 PAID_BEFORE_BILL` (date before the bill
date), `404 INVOICE_NOT_FOUND`, `409 BILL_CANCELLED`,
`409 NOTHING_TO_PAY` (₹0 bill), `409 ALREADY_PAID`.

`GET /api/purchases/:id` also returns `payment`: the active payment if the
bill is paid, else its latest cancelled payment, else `null`.

`POST /api/purchases` also takes `paid: { mode, bankId? }` ("Paid" on the form): the
bill is paid in full, dated the bill date, in the same transaction. Left out
= not paid.

### To confirm with the business
1. **Supplier with no GSTIN = 0%.** We force every line to 0% because an
   unregistered supplier cannot charge GST. Is that always right?
2. **The 1-rupee difference.** We work out GST and round-off ourselves.
   The supplier may have rounded differently, so our total can differ
   from their printed total by ₹1 or so. Should the ledger use our total,
   or should the user be able to type the supplier's total?
3. **Discounts.** Purchase discounts use the same 2-step stacking and
   spreading as sales. Do suppliers' discounts work the same way?
4. **Freight.** `shippingCost` is stored only, not taxed and not in the
   total or the ledger. Should freight be taxed and/or added to what we
   owe the supplier?

---

## 9. Payments and the party page

Rules (agreed):
- **Customers.** A receipt (amount + optional kasar = written-off money)
  goes into one pot that clears the **oldest** active sale bill first
  (FIFO). Part-paid bills keep the rest unpaid; extra money is **surplus**
  (advance) and is used by the next bill.
- **Which bills a receipt clears is never stored.** Owed, oldest unpaid
  date, last payment and bill status are calculated on every request
  (`src/core/payments.ts`), so cancelling a bill or a receipt re-flows
  everything by itself.
- **Suppliers.** Each purchase is paid in full by one payment (see
  `POST /purchases/:id/pay`). Their opening balance is paid in parts
  (`POST /payments/pay-opening`).
- **Opening balance.** What was owed BEFORE the "as on" day starts, one
  amount per side. Receipts clear it first, before any bill. It counts in
  owed, oldest unpaid date and the statement. Bills and payments dated
  before it are refused (`400 BEFORE_OPENING`).
- **Banks.** UPI, bank and cheque payments need `bankId` once the firm has a
  bank (`400 BANK_REQUIRED`); cash never keeps one. Applies to receive, pay,
  pay-opening and `paid` on a purchase.
- **Cancel payment:** owner only, reason required, stays visible as
  cancelled; the ledger gets an opposite entry. Cancelled bills drop out
  of dues.
- No future dates. A receipt before the first bill is allowed (surplus).
- Receipt numbers `R-1/2026-27`, `R-2/2026-27`, … per firm per financial year, gap-free (the year is part of the number, like bills).

Ledger: each payment writes ledger rows linked by `paymentId`:
receipt → customer **credit** (`payment_received`), kasar → separate
**credit** (`kasar`), purchase payment → supplier **debit**
(`payment_paid`), cancel → one opposite row (`cancel`). Old bill rows are
unchanged.

### `POST /api/payments/receive` — Firm (staff or owner)
| Field | Type | Rule |
|---|---|---|
| `contactId` | uuid | `customer` or `both` |
| `date` | string | `YYYY-MM-DD`, not in the future |
| `amount` | int | paise, > 0 |
| `kasar` | int | paise, >= 0, default 0 |
| `mode` | string | `cash` \| `upi` \| `bank` \| `cheque` |
| `note` | string | optional, max 200 |

→ `201 { "payment": Payment }` with `receiptNo: "R-7/2026-27"`.

Errors: `400 VALIDATION_FAILED`, `400 FUTURE_DATE`, `400 NOT_A_CUSTOMER`,
`404 CONTACT_NOT_FOUND`.

### `POST /api/payments/pay-opening` — Firm (staff or owner)
`{ contactId, date, amount, mode, bankId?, note? }` → `201 { "payment": Payment }`
(`direction: "paid"`, `invoiceId: null`). Errors: `409 NO_OPENING`,
`409 MORE_THAN_LEFT` ("Only ₹6,000.00 is left of the opening balance.").

### `PUT /api/contacts/:id/opening-balance` — Owner
`{ "side": "customer" | "supplier", "amount": 500000, "asOn": "2026-04-01" }` →
`200 { "opening": … }`. Amount 0 removes it (`"opening": null`). Errors:
`409 OLDER_ENTRIES` (the party has an older active bill or payment; the message
says which), `409 OPENING_ALREADY_PAID`, `400 FUTURE_DATE`.

### `POST /api/payments/:id/cancel` — Owner
`{ "reason": "1–200 chars" }` → `200 { "payment": Payment }`.
Errors: `403 FORBIDDEN`, `404 PAYMENT_NOT_FOUND`, `409 ALREADY_CANCELLED`.

### `GET /api/contacts/:id/account?tab=&side=&sort=&from=&to=&page=&pageSize=&all=` — Firm
The party page: summary cards plus **one page of one tab**.
`asCustomer` is set for `customer`/`both`, `asSupplier` for
`supplier`/`both`. Owed, oldest unpaid and the running balance are worked
out over every bill and ledger line; only `list` is paged.

- `tab`: `sales` (customers) | `purchases` (suppliers) | `statement`. A tab
  the party does not have falls back to its first tab; `tab` in the answer
  says which one was sent.
- `side`: `customer` | `supplier`, which ledger the Statement shows
  (only matters for a `both` party; never combined).
- `sort`: `newest` (default) | `oldest` (the older `order=` still works).
- `from`, `to`: the statement's dates; default this financial year.
- `all=1`: the whole range in one go, for Print and Excel.

```json
{
  "contact": Contact,
  "today": "2026-12-20",
  "asCustomer": {
    "opening": { "amount": 500000, "asOn": "2026-04-01", "paid": 200000, "due": 300000, "state": "part_paid" }, // or null
    "owed": 330000, "surplus": 0,
    "oldestUnpaidDate": "2026-11-08", "overdue": false,
    "lastPayment": { "date": "2026-11-20", "amount": 300000, "receiptNo": "R-1/2026-27" },
    "billCount": 45,
    "unpaidBills": [AccountBill]     // oldest first, due > 0: what Receive payment clears
  },
  "asSupplier": null,
  "tab": "sales", "side": "customer", "order": "newest",
  "range": { "from": "2026-04-01", "to": "2027-03-31" },
  "list": {
    "rows": [{ "id": "…", "date": "2026-11-01", "billNo": "1/2026-27",
               "total": 210000, "paid": 210000, "due": 0,
               "state": "paid", "paymentId": null }],
    "page": 1, "pageSize": 20, "total": 45
  },
  "payments": [],   // statement tab: payments whose lines are on this page
  "totals": null    // statement tab: { "opening", "debit", "credit", "closing" } over the whole range
}
```
Statement rows: `{ "date", "type", "billNo", "details", "particulars", "debit",
"credit", "balance", "invoiceId", "paymentId" }`. `type`: `opening` | `sale` |
`purchase` | `receipt` | `payment` | `kasar` | `cancel`.
- `totals.opening` = everything before `from`, plus an opening balance dated on
  `from`. `opening + debit − credit = closing`.
- `state`: `paid` | `part_paid` | `unpaid` | `cancelled`.
- `overdue`: customers only, oldest unpaid bill more than 60 days old.
- `balance` is running debit − credit, oldest first: positive = they owe us
  (Dr); negative = we owe them / advance (Cr). For a range that
  covers everything `totals.closing` equals
  `owed − surplus` (customers) or `−owed` (suppliers).
- Errors: `400 INVALID_TAB`, `400 INVALID_SIDE`, `400 INVALID_SORT`,
  `400 INVALID_PAGING`, `404 CONTACT_NOT_FOUND`.

`GET /api/contacts?withDues=1` adds `dues: { owed, surplus,
oldestUnpaidDate, overdue, supplierOwed }` to each contact on the page.

---

## 10. Summary (owner only)

Worked out live from active bills and payments; no total is stored. Cancelled
bills and payments never count. Bill dates decide the month; the year is April
to March. Staff get `403 FORBIDDEN`.

`Figures = { sales, purchases, received, paid, gstCollected, gstPaid }` in paise.
`sales`/`purchases` are bill totals, GST included. `received`/`paid` leave out kasar.
`Gst = { cgst, sgst, igst }`.

### `GET /api/summary/years` — Owner
→ `200 { "years": [{ "fy": "2026-27", ...Figures }], "total": Figures }`, newest first.
Years with a bill or payment; once there is a bill or an opening credit, also this year
and the opening credit's year, because credit carried into them shows there.

### `GET /api/summary/years/:fy` — Owner
```json
{
  "fy": "2026-27",
  "months": [{ "month": "2026-04", ...Figures }],   // always 12, April to March
  "quarters": [{ "quarter": "q1", ...Figures }],    // q1 = April to June
  "total": Figures,
  "gst": {
    "opening": { "month": "2026-04", "cgst": 0, "sgst": 0, "igst": 0 },  // or null
    "startsIn": "2026-04",                          // null: nothing to count yet
    "rows": [{ "month": "2026-04", "collected": Gst, "carriedIn": Gst, "purchase": Gst,
               "used": Gst, "cash": Gst, "carried": Gst }]
  }
}
```
GST to pay starts from the opening credit's month, or from the first bill's month
with no credit. It ends with this month, or the last bill's month if later.
`used` is by the tax it paid, so `collected − used = cash`; `carried` is by the
kind of credit. Over all three: `carriedIn + purchase − used = carried`.
The order of use is in `src/core/gst-credit.ts`.

### `GET /api/summary/years/:fy/periods/:period?type=&sort=&page=&pageSize=&all=` — Owner
`period`: a month (`2026-12`), a quarter (`q1`–`q4`) or `year`. `type`: `all`
(default) | `sales` | `purchases`, for the bills only. `all=1`: every bill, for Print.
```json
{
  "fy": "2026-27", "period": "2026-12", "from": "2026-12-01", "to": "2026-12-31",
  "sales": { "bills": 3, "taxable": 1, "cgst": 1, "sgst": 1, "igst": 0, "roundOff": 0, "total": 3,
             "rates": [{ "gstRateBp": 500, "taxable": 1, "cgst": 1, "sgst": 1, "igst": 0 }] },
  "purchases": { … the same … },
  "bills": { "rows": [SummaryBill], "page": 1, "pageSize": 20, "total": 3 }
}
```
`SummaryBill = { id, docType, date, billNo, partyId, partyName, partyGstin,
stateCode, taxable, cgst, sgst, igst, roundOff, total }`.

### `GET /api/summary/years/:fy/periods/:period/export` — Owner
For the CA's Excel file: `sales` and `purchases` as above, `saleBills` and
`purchaseBills` (every bill, oldest first), `hsn` (sales: `{ hsnCode, gstRateBp,
taxable, cgst, sgst, igst, quantities: [{ unit, qty }] }`) and `gst` (the GST to
pay rows of these months).

Errors: `400 INVALID_YEAR`, `400 INVALID_PERIOD`, `400 INVALID_TYPE`,
`400 INVALID_SORT`, `400 INVALID_PAGING`.

---

## 11. Not built yet (do not call)

credit / debit notes · staff users · cheque details and
bounce · WhatsApp · cash/bank split · expenses.
