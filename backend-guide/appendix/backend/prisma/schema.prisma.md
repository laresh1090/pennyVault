# backend/prisma/schema.prisma

Copy this file to `project/backend/prisma/schema.prisma`. 1046 lines. Generated from the real code: do not edit here.

```prisma
// PennyVault database schema
// After any change run:  npx prisma migrate dev --name what_you_changed

generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

// ---------------------------------------------------------------- ENUMS

enum Mode {
  TEST
  LIVE
}

enum MerchantStatus {
  ONBOARDING // signed up, still setting up
  PENDING_REVIEW // submitted, waiting for PennyVault admin
  ACTIVE // approved, live mode allowed
  SUSPENDED // blocked by admin
  REJECTED // review failed (can fix and resubmit)
}

enum MerchantRole {
  OWNER
  ADMIN
  FINANCE
  SUPPORT
  DEVELOPER
}

enum FeePaidBy {
  MERCHANT // PennyVault fee comes out of the merchant's share (default)
  CUSTOMER // PennyVault fee is added to what the customer pays
}

enum ReleasePolicy {
  ON_FIRST_PAYMENT // merchant gives the item after the first installment
  ON_FULL_PAYMENT // merchant gives the item after the last installment (layaway)
  MERCHANT_DECIDES // merchant decides per plan
}

enum PriceSource {
  CATALOG_ONLY // only products saved in PennyVault (safe, default)
  PAGE_PRICE_WITH_LIMITS // price read from the web page, within min/max (merchant must check)
  SERVER_SESSION // only sessions created by the merchant's server (safest)
}

enum Discovery {
  OFF // only items typed into the catalog
  REVIEW // items found on the merchant's website wait for approval (default)
  AUTO // items found on the website are offered at once if within the price limits
}

enum CheckoutStatus {
  OPEN // created, customer choosing a plan
  VERIFIED // customer verified their OTP code
  PAYMENT_PENDING // sent to Paystack, waiting for result
  COMPLETED // first payment succeeded, plan created
  EXPIRED
}

enum PlanStatus {
  ACTIVE
  OVERDUE
  COMPLETED // all installments paid on schedule
  PAID_OFF // customer paid everything early
  DEFAULTED // overdue longer than the grace period
  CANCELLED
  WRITTEN_OFF // defaulted, and the store stopped collecting: the rest is a loss (closed)
}

/// What happens when a plan defaults (overdue past the grace days). The store chooses.
enum DefaultAction {
  KEEP_CHARGING // keep trying the saved card on its retry days (the plan stays open)
  STOP_CHARGING // no more automatic charges; the buyer can still pay from the portal
  COLLECTIONS // stop charging and send the debt to the store's collections partner
  WRITE_OFF // close the plan; what is unpaid is written off
}

enum ReleaseStatus {
  NOT_RELEASED
  RELEASED
}

enum InstallmentStatus {
  UPCOMING // in the future
  DUE // due today
  FAILED // automatic charge failed, will retry
  OVERDUE // due date passed, not paid
  PAID
  WAIVED
  CANCELLED
}

enum TxnKind {
  FIRST_INSTALLMENT
  INSTALLMENT
  PAYOFF
  CARD_CHECK // small charge to save a new card (refunded)
}

enum TxnStatus {
  PENDING
  SUCCESS
  FAILED
  REFUNDED
  PARTIALLY_REFUNDED
}

enum Channel {
  EMAIL
  SMS
}

enum ActorType {
  SYSTEM
  ADMIN
  MERCHANT_USER
  CUSTOMER
  API_KEY
  AFFILIATE // a partner in the partner portal (bank details)
}

enum AdminRole {
  SUPER_ADMIN
  OPS
  FINANCE
  SUPPORT
}

// ---------------------------------------------------------------- MERCHANTS

model Merchant {
  id                     String         @id @default(cuid())
  businessName           String
  slug                   String         @unique
  industry               String?
  country                String         @default("NG")
  currency               String         @default("NGN")
  email                  String
  phone                  String?
  rcNumber               String?
  logoUrl                String?
  supportEmail           String?
  status                 MerchantStatus @default(ONBOARDING)
  liveEnabled            Boolean        @default(false)
  reviewNote             String?
  submittedAt            DateTime?
  approvedAt             DateTime?
  pvFeeBps               Int            @default(500) // new stores get the platform default (PlatformSetting fee.default_bps)
  pvFeeCapKobo           BigInt?
  settlementBankCode     String?
  settlementBankName     String?
  settlementAccountNo    String?
  settlementAccountName  String?
  paystackSubaccountTest String?
  paystackSubaccountLive String?
  allowedDomains         String[]       @default([])
  enabledProducts        String[]       @default([]) // installments | affiliates | harjota, picked at onboarding
  setupDone              String[]       @default([]) // products whose onboarding setup step is finished
  createdAt              DateTime       @default(now())
  updatedAt              DateTime       @updatedAt

  users            MerchantUser[]
  apiKeys          ApiKey[]
  rules            PlanRules?
  products         Product[]
  checkouts        CheckoutSession[]
  plans            Plan[]
  transactions     Transaction[]
  endpoints        WebhookEndpoint[]
  affiliateProgram AffiliateProgram?
  affiliates       Affiliate[]
  referrals        Referral[]
  affiliatePayouts AffiliatePayout[]
  paystackLinks    MerchantPaystackLink[]
  subscriptions    Subscription[]
  harjota          HarjotaWorkspace?
  outlets          HarjotaOutlet[]
  flags            MerchantFlag[]
}

model MerchantUser {
  id            String       @id @default(cuid())
  merchantId    String
  merchant      Merchant     @relation(fields: [merchantId], references: [id])
  email         String       @unique
  name          String
  role          MerchantRole @default(OWNER)
  passwordHash  String? // null until an invited user accepts
  emailVerified Boolean      @default(false)
  totpSecretEnc String? // 2FA secret (encrypted); null = 2FA off
  active        Boolean      @default(true)
  lastLoginAt   DateTime?
  createdAt     DateTime     @default(now())
}

model ApiKey {
  id            String    @id @default(cuid())
  merchantId    String
  merchant      Merchant  @relation(fields: [merchantId], references: [id])
  mode          Mode
  publicKey     String    @unique // pk_test_... / pk_live_...  (safe to put on websites)
  secretKeyHash String    @unique // sha256 of sk_test_... / sk_live_...  (secret never stored)
  secretLast4   String
  createdAt     DateTime  @default(now())
  revokedAt     DateTime?

  @@index([merchantId, mode])
}

model PlanRules {
  id                     String        @id @default(cuid())
  merchantId             String        @unique
  merchant               Merchant      @relation(fields: [merchantId], references: [id])
  allowedTenures         Int[]         @default([3, 4, 5, 6])
  markupBpsByTenure      Json          @default("{}") // {"3":500,"6":1000} = 5% for 3 months, 10% for 6
  minFirstPaymentBps     Int           @default(0) // 2000 = first payment at least 20% of total
  minPriceKobo           BigInt        @default(0)
  maxPriceKobo           BigInt?
  feePaidBy              FeePaidBy     @default(MERCHANT)
  earlyPayoffDiscountBps Int           @default(0)
  graceDays              Int           @default(14)
  lateFeeKobo            BigInt        @default(0)
  releasePolicy          ReleasePolicy @default(ON_FULL_PAYMENT)
  priceSource            PriceSource   @default(CATALOG_ONLY)
  discovery              Discovery     @default(REVIEW)
  reminderDaysBefore     Int[]         @default([3, 1])
  retryDays              Int[]         @default([1, 3]) // retry failed autopay 1 and 3 days after due date
  termsText              String?
  defaultAction          DefaultAction @default(KEEP_CHARGING)
  collectionsEmail       String? // the store's collections partner (COLLECTIONS)
  updatedAt              DateTime      @updatedAt
}

model Product {
  id               String            @id @default(cuid())
  merchantId       String
  merchant         Merchant          @relation(fields: [merchantId], references: [id])
  name             String
  sku              String?
  priceKobo        BigInt
  currency         String? // set for items read from a website; null = the merchant's currency
  imageUrl         String?
  active           Boolean           @default(true)
  source           String            @default("manual") // manual | website
  pageUrl          String? // product page the item was read from (normalised)
  needsReview      Boolean           @default(false) // found on the website, waiting for the merchant
  reviewReason     String? // new | price_drop | out_of_limits
  pendingPriceKobo BigInt? // a big price drop held until the merchant approves it
  planOptions      Json? // per-item plan settings; null = the store's rules
  variants         Json? // [{name, sku, priceKobo, ref}] read from the page (sizes, colours...)
  lastCheckedAt    DateTime? // our server last read the page
  lastSeenAt       DateTime? // the widget last showed this item
  createdAt        DateTime          @default(now())
  updatedAt        DateTime          @updatedAt
  checkouts        CheckoutSession[]

  @@unique([merchantId, sku])
  @@unique([merchantId, pageUrl])
  @@index([merchantId, needsReview])
}

// ---------------------------------------------------------------- CUSTOMERS

model Customer {
  id              String    @id @default(cuid())
  mode            Mode
  email           String
  phone           String?
  firstName       String
  lastName        String
  emailVerifiedAt DateTime?
  remindEmail     Boolean   @default(true)
  remindSms       Boolean   @default(true)
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt

  plans          Plan[]
  checkouts      CheckoutSession[]
  transactions   Transaction[]
  authorizations PaymentAuthorization[]

  @@unique([mode, email])
  @@index([mode, phone])
}

model PaymentAuthorization {
  id                   String    @id @default(cuid())
  mode                 Mode
  customerId           String
  customer             Customer  @relation(fields: [customerId], references: [id])
  authorizationCodeEnc String // ENCRYPTED Paystack authorization_code
  signature            String // Paystack card fingerprint: same card = same signature
  last4                String
  expMonth             String
  expYear              String
  cardType             String?
  bank                 String?
  reusable             Boolean
  createdAt            DateTime  @default(now())
  revokedAt            DateTime?
  plans                Plan[]

  @@index([customerId, signature])
}

// ---------------------------------------------------------------- CHECKOUT + PLANS

model CheckoutSession {
  id                String         @id @default(cuid())
  merchantId        String
  merchant          Merchant       @relation(fields: [merchantId], references: [id])
  mode              Mode
  source            String // catalog | page | server
  productId         String?
  product           Product?       @relation(fields: [productId], references: [id])
  itemName          String
  itemImageUrl      String?
  priceKobo         BigInt
  currency          String         @default("NGN")
  priceFromPage     Boolean        @default(false)
  pageUrl           String?
  merchantRef       String?
  returnUrl         String?
  status            CheckoutStatus @default(OPEN)
  tenure            Int?
  quote             Json? // frozen numbers the customer agreed to
  customerDraft     Json? // name/email/phone before OTP is verified
  prefill           Json? // buyer details the store's server sent (POST /v1/sessions): fills the form
  customerId        String?
  customer          Customer?      @relation(fields: [customerId], references: [id])
  checkoutTokenHash String? // proves the verified person is the one paying
  consent           Json? // exact terms + autopay consent, time, IP
  paystackRef       String?
  expiresAt         DateTime
  createdAt         DateTime       @default(now())
  updatedAt         DateTime       @updatedAt
  plan              Plan?

  @@index([merchantId, mode, createdAt])
  @@index([status, expiresAt])
}

model Plan {
  id              String                @id @default(cuid())
  merchantId      String
  merchant        Merchant              @relation(fields: [merchantId], references: [id])
  mode            Mode
  customerId      String
  customer        Customer              @relation(fields: [customerId], references: [id])
  checkoutId      String                @unique
  checkout        CheckoutSession       @relation(fields: [checkoutId], references: [id])
  productId       String?
  itemName        String
  merchantRef     String?
  priceFromPage   Boolean               @default(false)
  priceKobo       BigInt
  markupKobo      BigInt
  totalKobo       BigInt
  tenure          Int
  status          PlanStatus            @default(ACTIVE)
  releasePolicy   ReleasePolicy
  releaseStatus   ReleaseStatus         @default(NOT_RELEASED)
  amountPaidKobo  BigInt                @default(0)
  nextDueDate     DateTime?             @db.Date
  autopay         Boolean               @default(false)
  authorizationId String?
  authorization   PaymentAuthorization? @relation(fields: [authorizationId], references: [id])
  terms           Json // copy of merchant rules at purchase time
  consent         Json
  notes           String?
  createdAt       DateTime              @default(now())
  updatedAt       DateTime              @updatedAt
  completedAt     DateTime?
  cancelledAt     DateTime?
  chargesStopped  Boolean               @default(false) // no automatic charges (default action or the store)
  collectionsAt   DateTime? // sent to the store's collections partner
  writtenOffAt    DateTime?
  writtenOffKobo  BigInt? // what was still unpaid when it was written off

  installments Installment[]
  transactions Transaction[]

  @@index([merchantId, mode, status])
  @@index([customerId])
  @@index([merchantId, merchantRef])
}

model Installment {
  id            String            @id @default(cuid())
  planId        String
  plan          Plan              @relation(fields: [planId], references: [id])
  sequence      Int // 1, 2, 3...
  dueDate       DateTime          @db.Date
  amountKobo    BigInt
  lateFeeKobo   BigInt            @default(0)
  status        InstallmentStatus @default(UPCOMING)
  paidAt        DateTime?
  attemptCount  Int               @default(0)
  nextAttemptAt DateTime?
  transactions  Transaction[]

  @@unique([planId, sequence])
  @@index([status, dueDate])
  @@index([status, nextAttemptAt])
}

// ---------------------------------------------------------------- MONEY

model Transaction {
  id              String        @id @default(cuid())
  mode            Mode
  merchantId      String
  merchant        Merchant      @relation(fields: [merchantId], references: [id])
  customerId      String
  customer        Customer      @relation(fields: [customerId], references: [id])
  planId          String?
  plan            Plan?         @relation(fields: [planId], references: [id])
  installmentId   String?
  installment     Installment?  @relation(fields: [installmentId], references: [id])
  checkoutId      String?
  kind            TxnKind
  status          TxnStatus     @default(PENDING)
  paystackRef     String        @unique
  channel         String?
  currency        String        @default("NGN") // also picks the Paystack account (lib/paystack.ts)
  amountKobo      BigInt
  paystackFeeKobo BigInt        @default(0)
  pvFeeKobo       BigInt        @default(0)
  merchantNetKobo BigInt        @default(0)
  refundedKobo    BigInt        @default(0)
  failureReason   String?
  needsReview     Boolean       @default(false)
  reviewNote      String?
  // Recorded by the store by hand (the buyer paid cash, transfer, POS...). Never went through
  // Paystack: it can't be refunded or reconciled there, and PennyVault's fee on it is owed by the store.
  manual          Boolean       @default(false)
  recordedById    String? // the MerchantUser who recorded it
  feeCollectedAt  DateTime? // manual payments: when PennyVault collected its fee from the store
  meta            Json?
  raw             Json? // cleaned Paystack response (no card tokens)
  paidAt          DateTime?
  createdAt       DateTime      @default(now())
  updatedAt       DateTime      @updatedAt
  ledger          LedgerEntry[]

  @@index([merchantId, mode, createdAt])
  @@index([status, createdAt])
  @@index([checkoutId])
  @@index([manual, feeCollectedAt])
}

model LedgerEntry {
  id            String      @id @default(cuid())
  mode          Mode
  transactionId String
  transaction   Transaction @relation(fields: [transactionId], references: [id])
  account       String // CUSTOMER_PAYMENT | PAYSTACK_FEE | PV_REVENUE | MERCHANT_SETTLEMENT | REFUND
  amountKobo    BigInt // + money in, - money out. Entries for one payment add up to 0.
  createdAt     DateTime    @default(now())

  @@index([transactionId])
  @@index([mode, account, createdAt])
}

// ---------------------------------------------------------------- MESSAGING

model Notification {
  id         String    @id @default(cuid())
  mode       Mode
  channel    Channel
  template   String
  to         String
  data       Json
  planId     String?
  dedupeKey  String    @unique // stops the same message being sent twice
  status     String    @default("queued") // queued | sent | failed
  providerId String?
  error      String?
  sentAt     DateTime?
  createdAt  DateTime  @default(now())

  @@index([status, createdAt])
  @@index([planId])
}

model Otp {
  id         String    @id @default(cuid())
  target     String
  purpose    String
  codeHash   String
  attempts   Int       @default(0)
  expiresAt  DateTime
  consumedAt DateTime?
  createdAt  DateTime  @default(now())

  @@index([target, purpose])
}

// ---------------------------------------------------------------- WEBHOOKS

model WebhookEventIn {
  id          String    @id @default(cuid())
  mode        Mode
  dedupeKey   String    @unique
  event       String
  payload     Json
  receivedAt  DateTime  @default(now())
  processedAt DateTime?
  error       String?
}

/// A merchant's server address that receives our signed events (services/merchant-webhooks.ts).
model WebhookEndpoint {
  id          String            @id @default(cuid())
  merchantId  String
  merchant    Merchant          @relation(fields: [merchantId], references: [id])
  mode        Mode
  url         String
  description String?
  secretEnc   String // the signing secret (whsec_...), encrypted
  events      String[]          @default([]) // empty = every event
  active      Boolean           @default(true)
  createdAt   DateTime          @default(now())
  updatedAt   DateTime          @default(now()) @updatedAt
  deliveries  WebhookDelivery[]

  @@index([merchantId, mode])
}

/// One event for one endpoint, and how sending it went. Retried on nextAttemptAt.
model WebhookDelivery {
  id            String          @id @default(cuid())
  endpointId    String
  endpoint      WebhookEndpoint @relation(fields: [endpointId], references: [id], onDelete: Cascade)
  eventId       String // evt_..., the same for every endpoint and every retry of one event
  event         String
  payload       Json // the exact event sent (id, type, created, mode, data)
  attempt       Int             @default(0) // tries made so far
  status        String          @default("pending") // pending | delivered | failed
  responseCode  Int?
  lastError     String?
  durationMs    Int?
  nextAttemptAt DateTime?
  deliveredAt   DateTime?
  createdAt     DateTime        @default(now())
  updatedAt     DateTime        @updatedAt

  @@unique([endpointId, eventId])
  @@index([endpointId, createdAt])
  @@index([status, nextAttemptAt])
}

// ---------------------------------------------------------------- ADMIN + AUDIT

model AdminUser {
  id            String    @id @default(cuid())
  email         String    @unique
  name          String
  role          AdminRole
  passwordHash  String? // null until the person opens their setup link
  totpSecretEnc String? // 2FA is required for every admin; null until set up
  active        Boolean   @default(true)
  invitedById   String?
  lastLoginAt   DateTime?
  createdAt     DateTime  @default(now())
}

model AuditLog {
  id         String    @id @default(cuid())
  actorType  ActorType
  actorId    String?
  merchantId String?
  action     String
  targetType String?
  targetId   String?
  before     Json?
  after      Json?
  ip         String?
  createdAt  DateTime  @default(now())

  @@index([merchantId, createdAt])
  @@index([action, createdAt])
}

model FeatureFlag {
  key         String   @id
  enabled     Boolean  @default(false)
  description String?
  updatedAt   DateTime @updatedAt
}

/// A feature switched on or off for one store, over the global FeatureFlag (lib/flags.ts).
model MerchantFlag {
  merchantId String
  merchant   Merchant @relation(fields: [merchantId], references: [id], onDelete: Cascade)
  key        String
  enabled    Boolean
  updatedAt  DateTime @updatedAt

  @@id([merchantId, key])
}

/// Settings PennyVault staff change in the console (services/platform-settings.ts).
model PlatformSetting {
  key         String   @id
  value       Json
  updatedById String?
  updatedAt   DateTime @updatedAt
}

model ReconciliationRun {
  id         String   @id @default(cuid())
  mode       Mode
  date       DateTime @db.Date
  checked    Int
  mismatches Json
  createdAt  DateTime @default(now())

  @@unique([mode, date])
}

// ---------------------------------------------------------------- AFFILIATES (program settings)

enum CommissionType {
  PERCENT // commissionBps of each sale
  FIXED // commissionKobo per sale
  PER_INSTALLMENT // commissionBps of each installment as it is collected
}

enum AffiliateApproval {
  MANUAL // merchant approves each applicant
  AUTO // anyone who applies is in
}

enum PayoutSchedule {
  WEEKLY
  MONTHLY
}

model AffiliateProgram {
  id             String             @id @default(cuid())
  merchantId     String             @unique
  merchant       Merchant           @relation(fields: [merchantId], references: [id])
  programName    String
  commissionType CommissionType     @default(PERCENT)
  commissionBps  Int                @default(500) // 500 = 5%
  commissionKobo BigInt             @default(0)
  approval       AffiliateApproval  @default(MANUAL)
  payoutSchedule PayoutSchedule     @default(WEEKLY)
  holdDays       Int                @default(14) // commission waits out the refund window
  cookieDays     Int                @default(30) // how long a click still earns credit
  structure      AffiliateStructure @default(DIRECT)
  levels         Int                @default(1) // NESTED: levels that earn on a sale (2..5); DIRECT is always 1
  levelBps       Int[]              @default([]) // PERCENT: upline rate for level 2..levels (bps of the sale)
  levelKobo      BigInt[]           @default([]) // FIXED: upline amount for level 2..levels
  attribution    Attribution        @default(LAST_CLICK)
  minPayoutKobo  BigInt             @default(0) // balances below this wait for the next payout
  taxBps         Int                @default(0) // withholding tax kept back from each payout line (E2): 50..2500, 0 = off
  terms          String? // shown on the join page
  landingUrl     String? // where short links (/r/<store>/<code>) send people; default the store's first website
  paused         Boolean            @default(false) // no new applicants and no new sales credited
  createdAt      DateTime           @default(now())
  updatedAt      DateTime           @updatedAt
}

enum AffiliateStructure {
  DIRECT // affiliates earn on their own sales only
  NESTED // affiliates recruit sub-affiliates and earn a share of their sales (real-estate style)
}

enum Attribution {
  LAST_CLICK // the latest affiliate link a visitor used gets the sale
  FIRST_CLICK // the first one within the cookie window keeps it
}

// ---------------------------------------------------------------- AFFILIATES (people, sales, payouts)

enum AffiliateStatus {
  PENDING // applied, waiting for the store
  ACTIVE
  PAUSED // earns nothing while paused; link clicks still counted
  REMOVED
  REJECTED
}

/**
 * A person promoting one store. The same email can promote many stores (one row each).
 * The upline is fixed at joining: parentId, and ancestorIds (nearest first) for fast lookups.
 */
model Affiliate {
  id              String          @id @default(cuid())
  merchantId      String
  merchant        Merchant        @relation(fields: [merchantId], references: [id])
  email           String
  name            String
  phone           String?
  code            String // in links: ?ref=<code>, unique per store
  status          AffiliateStatus @default(PENDING)
  parentId        String?
  parent          Affiliate?      @relation("AffiliateTree", fields: [parentId], references: [id])
  children        Affiliate[]     @relation("AffiliateTree")
  ancestorIds     String[]        @default([]) // upline, nearest first
  depth           Int             @default(0) // 0 = joined directly with the store
  promoteWhere    String?
  note            String? // the store's private note
  commissionBps   Int? // own rate for their direct sales (PERCENT programs)
  commissionKobo  BigInt? // own amount for their direct sales (FIXED programs)
  bankCode        String?
  bankName        String?
  accountNumber   String?
  accountName     String?
  recipientTest   String? // Paystack transfer recipient on the store's account
  recipientLive   String?
  emailVerifiedAt DateTime?
  approvedAt      DateTime?
  createdAt       DateTime        @default(now())
  updatedAt       DateTime        @updatedAt

  clicks      AffiliateClick[]
  coupons     AffiliateCoupon[]
  referrals   Referral[]
  commissions Commission[]
  payoutItems AffiliatePayoutItem[]

  @@unique([merchantId, code])
  @@unique([merchantId, email])
  @@index([merchantId, status])
  @@index([parentId])
  @@index([email])
}

model AffiliateClick {
  id          String    @id @default(cuid())
  merchantId  String
  affiliateId String
  affiliate   Affiliate @relation(fields: [affiliateId], references: [id])
  mode        Mode
  visitorId   String // random id the script keeps on the visitor's device
  landingUrl  String?
  ipHash      String?
  createdAt   DateTime  @default(now())

  @@index([affiliateId, createdAt])
  @@index([merchantId, mode, createdAt])
}

/**
 * A coupon code that credits an affiliate (e.g. TUNDE10). The discount itself lives in the store's
 * own checkout; PennyVault only knows which affiliate a code belongs to. Stored upper-case.
 */
model AffiliateCoupon {
  id          String    @id @default(cuid())
  merchantId  String
  affiliateId String
  affiliate   Affiliate @relation(fields: [affiliateId], references: [id])
  code        String
  discount    String? // what the buyer gets, shown to the affiliate, e.g. "10% off"
  active      Boolean   @default(true)
  createdAt   DateTime  @default(now())
  updatedAt   DateTime  @updatedAt

  @@unique([merchantId, code])
  @@index([affiliateId])
}

enum ReferralSource {
  API // the store's server, with its secret key
  BROWSER // PennyVault.track() on the thank-you page: waits for the store's approval
  MANUAL // typed in on the dashboard
}

enum ReferralStatus {
  PENDING_REVIEW
  APPROVED
  REJECTED
  REFUNDED // fully refunded (a part refund stays APPROVED with refundedKobo)
}

/**
 * A sale an affiliate brought in. Commissions for every earning level hang off it.
 */
model Referral {
  id            String         @id @default(cuid())
  merchantId    String
  merchant      Merchant       @relation(fields: [merchantId], references: [id])
  mode          Mode
  affiliateId   String
  affiliate     Affiliate      @relation(fields: [affiliateId], references: [id])
  source        ReferralSource
  status        ReferralStatus
  orderRef      String // the store's order number
  amountKobo    BigInt
  refundedKobo  BigInt         @default(0)
  currency      String
  customerEmail String?
  clickId       String?
  couponCode    String? // the affiliate's coupon the buyer used, if that is how the sale was credited
  flag          String? // why it looks odd, e.g. self_referral
  note          String?
  occurredAt    DateTime
  reviewedAt    DateTime?
  createdAt     DateTime       @default(now())
  updatedAt     DateTime       @updatedAt

  commissions Commission[]

  @@unique([merchantId, mode, orderRef])
  @@index([merchantId, mode, status, occurredAt])
  @@index([affiliateId, occurredAt])
}

enum CommissionStatus {
  HELD // waiting out the hold days
  AVAILABLE // can go into the next payout
  IN_PAYOUT
  PAID
  CANCELLED
}

/**
 * What one affiliate earns from one sale at one level (1 = they made the sale, 2 = their upline...).
 * A refund after payment adds a negative row (adjustsId) that the next payout takes off.
 */
model Commission {
  id           String               @id @default(cuid())
  merchantId   String
  mode         Mode
  referralId   String
  referral     Referral             @relation(fields: [referralId], references: [id])
  affiliateId  String
  affiliate    Affiliate            @relation(fields: [affiliateId], references: [id])
  level        Int
  amountKobo   BigInt
  currency     String
  status       CommissionStatus
  availableAt  DateTime
  adjustsId    String?
  payoutItemId String?
  payoutItem   AffiliatePayoutItem? @relation(fields: [payoutItemId], references: [id])
  createdAt    DateTime             @default(now())
  updatedAt    DateTime             @updatedAt

  @@index([affiliateId, status])
  @@index([merchantId, mode, status, availableAt])
  @@index([referralId])
}

enum PayoutMethod {
  PAYSTACK // transfers from the store's own Paystack balance
  MANUAL // the store paid from its bank and marked it paid
}

enum PayoutStatus {
  DRAFT // waiting for the store to review
  PROCESSING // transfers sent, waiting for results
  PAID
  PARTLY_PAID // some lines failed (they go back to available)
  FAILED // every line failed
  CANCELLED
}

enum PayoutItemStatus {
  PENDING
  SENDING
  PAID
  FAILED
  REMOVED // the store took it out of this batch
}

model AffiliatePayout {
  id          String        @id @default(cuid())
  merchantId  String
  merchant    Merchant      @relation(fields: [merchantId], references: [id])
  mode        Mode
  currency    String
  periodEnd   DateTime      @db.Date
  status      PayoutStatus  @default(DRAFT)
  method      PayoutMethod?
  totalKobo   BigInt        @default(0) // what is sent (after tax)
  taxKobo     BigInt        @default(0) // tax kept back across its lines
  createdById String?
  paidById    String?
  paidAt      DateTime?
  createdAt   DateTime      @default(now())
  updatedAt   DateTime      @updatedAt

  items AffiliatePayoutItem[]

  @@index([merchantId, mode, status])
}

model AffiliatePayoutItem {
  id            String           @id @default(cuid())
  payoutId      String
  payout        AffiliatePayout  @relation(fields: [payoutId], references: [id])
  affiliateId   String
  affiliate     Affiliate        @relation(fields: [affiliateId], references: [id])
  grossKobo     BigInt           @default(0) // what they earned in this line
  taxBps        Int              @default(0) // withholding rate when the line was made (E2)
  taxKobo       BigInt           @default(0) // tax the store keeps back and pays to the tax office
  amountKobo    BigInt // what is sent: grossKobo - taxKobo
  status        PayoutItemStatus @default(PENDING)
  reference     String           @unique
  transferCode  String?
  bankName      String?
  accountNumber String?
  accountName   String?
  failureReason String?
  paidAt        DateTime?
  createdAt     DateTime         @default(now())
  updatedAt     DateTime         @updatedAt

  commissions Commission[]

  @@index([payoutId])
  @@index([affiliateId])
}

/**
 * The store's own Paystack secret key, for paying its affiliates from its own balance.
 */
model MerchantPaystackLink {
  id         String   @id @default(cuid())
  merchantId String
  merchant   Merchant @relation(fields: [merchantId], references: [id])
  mode       Mode
  secretEnc  String // encrypted (lib/crypto)
  last4      String
  checkedAt  DateTime
  createdAt  DateTime @default(now())
  updatedAt  DateTime @updatedAt

  @@unique([merchantId, mode])
}

// ---------------------------------------------------------------- SUBSCRIPTIONS (PennyVault billing)

enum SubscriptionStatus {
  TRIALING
  ACTIVE
  PAST_DUE // a charge failed; the product pauses after the grace days
  CANCELLED
}

/**
 * A store's subscription to a product (only billed when staff switch that product to Subscription).
 */
model Subscription {
  id               String             @id @default(cuid())
  merchantId       String
  merchant         Merchant           @relation(fields: [merchantId], references: [id])
  product          String // affiliates
  status           SubscriptionStatus
  currency         String
  amountKobo       BigInt
  trialEndsAt      DateTime?
  currentPeriodEnd DateTime?
  authorizationEnc String? // the saved card's Paystack authorization (encrypted)
  cardLast4        String?
  cardBrand        String?
  billingEmail     String?
  pastDueSince     DateTime?
  cancelledAt      DateTime?
  createdAt        DateTime           @default(now())
  updatedAt        DateTime           @updatedAt

  invoices SubscriptionInvoice[]

  @@unique([merchantId, product])
  @@index([status, currentPeriodEnd])
}

enum InvoiceStatus {
  PENDING
  PAID
  FAILED
}

enum InvoiceKind {
  PERIOD // a month of the subscription
  CARD // a small card check to save a new card, refunded at once
}

model SubscriptionInvoice {
  id             String        @id @default(cuid())
  subscriptionId String
  subscription   Subscription  @relation(fields: [subscriptionId], references: [id])
  kind           InvoiceKind   @default(PERIOD)
  auto           Boolean       @default(false) // charged to the saved card by the billing job (not paid on Paystack's page)
  amountKobo     BigInt
  currency       String
  periodStart    DateTime
  periodEnd      DateTime
  status         InvoiceStatus @default(PENDING)
  reference      String        @unique
  attempts       Int           @default(0)
  failureReason  String?
  paidAt         DateTime?
  refundedAt     DateTime? // CARD: the check was given back
  createdAt      DateTime      @default(now())
  updatedAt      DateTime      @updatedAt

  @@index([subscriptionId, createdAt])
}

// ---------------------------------------------------------------- HARJOTA (profit and loss workspace)

enum OutletKind {
  SHOP
  WEBSITE
  SOCIAL
  MARKETPLACE
  PENNYVAULT
  OTHER
}

model HarjotaWorkspace {
  id             String   @id @default(cuid())
  merchantId     String   @unique
  merchant       Merchant @relation(fields: [merchantId], references: [id])
  weekStartsOn   Int      @default(1) // 0 = Sunday, 1 = Monday ... (when the weekly report period starts)
  reportEmail    String
  costCategories String[] @default([])
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
}

model HarjotaOutlet {
  id         String     @id @default(cuid())
  merchantId String
  merchant   Merchant   @relation(fields: [merchantId], references: [id])
  name       String
  kind       OutletKind
  active     Boolean    @default(true)
  createdAt  DateTime   @default(now())

  @@index([merchantId])
}
```
