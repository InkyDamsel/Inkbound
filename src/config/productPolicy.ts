import { getRuntimePlatform, isNativeRuntime } from '../platform/runtimePlatform';
import { WEB_SUPPORT_DEVELOPER_URL, webBillingIsOpen, androidBillingIsSupported, iosBillingIsSupported } from './billingReleasePolicy';

export type FeatureTier = 'free' | 'premium';
export type ProductFeature =
  | 'batchEdit'
  | 'detailedReports'
  | 'advancedInsights'
  | 'monthlyWrapped'
  | 'yearInBooks'
  | 'bookshelfThroughTime'
  | 'seriesCore'
  | 'seriesInsights'
  | 'collections'
  | 'readingProgress'
  | 'readingCalendar'
  | 'studio'
  | 'completeExport';

const featurePolicy: Record<ProductFeature, FeatureTier> = {
  // Basic library cleanup is core data management. Readers should never need
  // Premium just to correct imported status, ownership, format, or type in bulk.
  batchEdit: 'free',
  detailedReports: 'premium',
  advancedInsights: 'premium',
  monthlyWrapped: 'premium',
  yearInBooks: 'premium',
  bookshelfThroughTime: 'premium',
  seriesCore: 'free',
  seriesInsights: 'premium',
  collections: 'free',
  readingProgress: 'free',
  readingCalendar: 'free',
  studio: 'free',
  completeExport: 'free',
};

// Native builds are stamped before any runtime code runs. Keep the public
// Stripe support link out of native artifacts even if local web env is reused.
const nativeBuild = import.meta.env?.VITE_RUNTIME_TARGET === 'android' || import.meta.env?.VITE_RUNTIME_TARGET === 'ios';
const nativeRuntime = nativeBuild || isNativeRuntime();
const subscriptionsOpen = webBillingIsOpen(import.meta.env?.PROD === true, nativeRuntime, import.meta.env?.VITE_PREMIUM_SUBSCRIPTIONS_OPEN)
  || androidBillingIsSupported(getRuntimePlatform())
  || iosBillingIsSupported(getRuntimePlatform());
const supportDeveloperUrl = nativeBuild ? undefined : nativeRuntime ? undefined : WEB_SUPPORT_DEVELOPER_URL;

export const PRODUCT_POLICY = {
  library: {
    freeItemLimit: Infinity,
    unlimitedImports: true,
    dataExportIncluded: true,
  },
  premium: {
    subscriptionsOpen,
    supportDeveloperUrl,
    plannedMonthlyPrice: 6.99,
    plannedAnnualPrice: 59.99,
    trialDays: 7,
    trialRequiresPaymentMethod: false,
  },
  features: featurePolicy,
} as const;

export const isFeatureAvailableToFree = (feature: ProductFeature) => PRODUCT_POLICY.features[feature] === 'free';

export const PREMIUM_FEATURE_SUMMARY = [
  'Advanced reading insights and detailed reports',
  'Monthly Wrapped and Year in Books reflections',
  'Bookshelf Through Time and deeper reading-history views',
  'Deeper Series Insights',
] as const;

export const PREMIUM_UPGRADE_REASON = 'Premium adds advanced insights, Wrapped, Year in Books, deeper Series Insights, and historical shelf views.';
