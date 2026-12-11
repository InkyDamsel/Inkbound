package com.inkydameinteractive.inkbound;

import android.content.Intent;
import android.net.Uri;
import android.os.Looper;

import com.android.billingclient.api.AcknowledgePurchaseParams;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

@CapacitorPlugin(name = "InkboundPlayBilling")
public class PlayBillingPlugin extends Plugin implements PurchasesUpdatedListener {
    private static final String PRODUCT_ID = "inkbound_premium";
    private static final String PACKAGE_NAME = "com.inkydameinteractive.inkbound";

    private BillingClient billingClient;
    private PluginCall pendingPurchaseCall;
    private boolean purchaseLaunched;
    private boolean connecting;
    private int connectionGeneration;
    private final List<ReadyRequest> waitingForConnection = new ArrayList<>();

    @Override
    public void load() {
        billingClient = BillingClient.newBuilder(getContext())
            .setListener(this)
            .enablePendingPurchases(
                PendingPurchasesParams.newBuilder()
                    .enableOneTimeProducts()
                    .build()
            )
            .build();
    }

    private interface ReadyAction {
        void run();
    }

    private static final class ReadyRequest {
        final PluginCall call;
        final ReadyAction action;
        final boolean purchase;

        ReadyRequest(PluginCall call, ReadyAction action, boolean purchase) {
            this.call = call;
            this.action = action;
            this.purchase = purchase;
        }
    }

    // Capacitor invokes plugin methods on its worker thread. Keep BillingClient
    // calls and the connection/purchase state together on Android's UI thread.
    private void onMainThread(Runnable action) {
        if (Looper.myLooper() == Looper.getMainLooper()) action.run();
        else getBridge().executeOnMainThread(action);
    }

    private void clearPurchase(PluginCall call) {
        if (pendingPurchaseCall != call) return;
        pendingPurchaseCall = null;
        purchaseLaunched = false;
    }

    private void rejectBeforeLaunch(PluginCall call, String message) {
        clearPurchase(call);
        call.reject(message, "PLAY_PRELAUNCH");
    }

    private void runReadyAction(PluginCall call, ReadyAction action) {
        try {
            action.run();
        } catch (RuntimeException error) {
            if (pendingPurchaseCall == call && purchaseLaunched) {
                clearPurchase(call);
                call.reject("Google Play could not report the purchase result. Use Restore purchase before retrying.");
            } else {
                rejectBeforeLaunch(call, "Google Play Billing could not complete the request. Please try again.");
            }
        }
    }

    private void whenReady(PluginCall call, ReadyAction action) {
        onMainThread(() -> whenReadyOnMainThread(call, action));
    }

    private void whenReadyOnMainThread(PluginCall call, ReadyAction action) {
        if (billingClient != null && billingClient.isReady()) {
            runReadyAction(call, action);
            return;
        }
        if (billingClient == null) {
            rejectBeforeLaunch(call, "Google Play Billing is unavailable on this device.");
            return;
        }
        waitingForConnection.add(new ReadyRequest(call, action, pendingPurchaseCall == call));
        if (connecting) return;
        connecting = true;
        final int generation = ++connectionGeneration;
        try {
            billingClient.startConnection(new BillingClientStateListener() {
                @Override
                public void onBillingSetupFinished(BillingResult billingResult) {
                    onMainThread(() -> finishConnection(generation,
                        billingResult.getResponseCode() == BillingClient.BillingResponseCode.OK
                            ? null : "Google Play Billing could not connect: " + billingResult.getDebugMessage()));
                }

                @Override
                public void onBillingServiceDisconnected() {
                    // The next billing action reconnects. Do not fail an already-launched Play UI.
                    onMainThread(() -> finishConnection(generation, "Google Play Billing disconnected before it was ready. Please try again."));
                }
            });
        } catch (RuntimeException error) {
            finishConnection(generation, "Google Play Billing could not connect. Please try again.");
        }
    }

    private void finishConnection(int generation, String failure) {
        if (!connecting || generation != connectionGeneration) return;
        connecting = false;
        List<ReadyRequest> requests = new ArrayList<>(waitingForConnection);
        waitingForConnection.clear();
        for (ReadyRequest request : requests) {
            if (request.purchase && pendingPurchaseCall != request.call) continue;
            if (failure != null) rejectBeforeLaunch(request.call, failure);
            else runReadyAction(request.call, request.action);
        }
    }

    private void queryPremiumProduct(PluginCall call, ReadyActionWithProduct action) {
        final boolean purchaseRequest = pendingPurchaseCall == call;
        QueryProductDetailsParams.Product product = QueryProductDetailsParams.Product.newBuilder()
            .setProductId(PRODUCT_ID)
            .setProductType(BillingClient.ProductType.SUBS)
            .build();
        QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
            .setProductList(Collections.singletonList(product))
            .build();

        billingClient.queryProductDetailsAsync(params, (billingResult, queryResult) -> onMainThread(() -> {
            if (purchaseRequest && pendingPurchaseCall != call) return;
            runReadyAction(call, () -> {
                if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                    rejectBeforeLaunch(call, "Google Play could not load Inkbound Premium: " + billingResult.getDebugMessage());
                    return;
                }
                List<ProductDetails> details = queryResult.getProductDetailsList();
                if (details == null || details.isEmpty()) {
                    rejectBeforeLaunch(call, "Inkbound Premium is not available for this Google Play account yet.");
                    return;
                }
                action.run(details.get(0));
            });
        }));
    }

    private interface ReadyActionWithProduct {
        void run(ProductDetails productDetails);
    }

    @PluginMethod
    public void prices(PluginCall call) {
        whenReady(call, () -> queryPremiumProduct(call, product -> {
            JSObject result = new JSObject();
            List<ProductDetails.SubscriptionOfferDetails> offers = product.getSubscriptionOfferDetails();
            if (offers != null) {
                for (ProductDetails.SubscriptionOfferDetails offer : offers) {
                    String plan = offer.getBasePlanId();
                    if (offer.getOfferId() != null || (!"monthly".equals(plan) && !"annual".equals(plan))) continue;
                    List<ProductDetails.PricingPhase> phases = offer.getPricingPhases().getPricingPhaseList();
                    if (phases.size() == 1) result.put(plan, phases.get(0).getFormattedPrice());
                }
            }
            call.resolve(result);
        }));
    }

    private void notStarted(PluginCall call, String message) {
        clearPurchase(call);
        JSObject result = new JSObject();
        result.put("notStarted", true);
        result.put("message", message);
        call.resolve(result);
    }

    @PluginMethod
    public void purchase(PluginCall call) {
        onMainThread(() -> purchaseOnMainThread(call));
    }

    private void purchaseOnMainThread(PluginCall call) {
        String basePlanId = call.getString("basePlanId", "");
        String obfuscatedAccountId = call.getString("obfuscatedAccountId", "");
        if (!"monthly".equals(basePlanId) && !"annual".equals(basePlanId)) {
            notStarted(call, "Choose a valid Inkbound Premium plan.");
            return;
        }
        if (obfuscatedAccountId.isEmpty() || obfuscatedAccountId.length() > 64) {
            notStarted(call, "Inkbound could not identify the signed-in account for Google Play Billing.");
            return;
        }
        if (pendingPurchaseCall != null) {
            call.reject("Another Google Play purchase is already in progress.");
            return;
        }
        pendingPurchaseCall = call;
        purchaseLaunched = false;

        whenReady(call, () -> queryPremiumProduct(call, productDetails -> {
            if (pendingPurchaseCall != call) return;
            List<ProductDetails.SubscriptionOfferDetails> offers = productDetails.getSubscriptionOfferDetails();
            if (offers == null || offers.isEmpty()) {
                notStarted(call, "Google Play did not return any eligible Inkbound Premium plans.");
                return;
            }

            List<ProductDetails.SubscriptionOfferDetails> matches = new ArrayList<>();
            for (ProductDetails.SubscriptionOfferDetails offer : offers) {
                if (basePlanId.equals(offer.getBasePlanId()) && offer.getOfferId() == null && offer.getPricingPhases().getPricingPhaseList().size() == 1) matches.add(offer);
            }
            if (matches.isEmpty()) {
                notStarted(call, "The selected Inkbound Premium plan is not available for this Google Play account.");
                return;
            }
            matches.sort(Comparator.comparing(offer -> offer.getOfferId() == null ? 0 : 1));
            ProductDetails.SubscriptionOfferDetails selectedOffer = matches.get(0);

            BillingFlowParams.ProductDetailsParams productParams = BillingFlowParams.ProductDetailsParams.newBuilder()
                .setProductDetails(productDetails)
                .setOfferToken(selectedOffer.getOfferToken())
                .build();
            BillingFlowParams flowParams = BillingFlowParams.newBuilder()
                .setProductDetailsParamsList(Collections.singletonList(productParams))
                .setObfuscatedAccountId(obfuscatedAccountId)
                .build();

            if (getActivity() == null || getActivity().isFinishing() || getActivity().isDestroyed()) {
                notStarted(call, "Reopen Inkbound before starting a Google Play purchase.");
                return;
            }
            purchaseLaunched = true;
            final BillingResult launchResult;
            try {
                launchResult = billingClient.launchBillingFlow(getActivity(), flowParams);
            } catch (RuntimeException error) {
                clearPurchase(call);
                // The store may have started before an exception was returned.
                // Preserve the backend reservation until Restore can reconcile it.
                call.reject("Google Play could not report the purchase result. Use Restore purchase before retrying.");
                return;
            }
            if (pendingPurchaseCall != call) return;
            if (launchResult.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                if (launchResult.getResponseCode() == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) {
                    clearPurchase(call);
                    call.reject("A Google Play purchase already exists. Use Restore purchase.");
                } else {
                    notStarted(call, "Google Play could not start the purchase: " + launchResult.getDebugMessage());
                }
            }
        }));
    }

    @Override
    public void onPurchasesUpdated(BillingResult billingResult, List<Purchase> purchases) {
        onMainThread(() -> handlePurchasesUpdated(billingResult, purchases));
    }

    private void handlePurchasesUpdated(BillingResult billingResult, List<Purchase> purchases) {
        PluginCall call = pendingPurchaseCall;
        if (call == null || !purchaseLaunched) return;

        if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.USER_CANCELED) {
            clearPurchase(call);
            JSObject result = new JSObject();
            result.put("canceled", true);
            call.resolve(result);
            return;
        }
        if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK || purchases == null || purchases.isEmpty()) {
            clearPurchase(call);
            call.reject("Google Play did not complete the purchase: " + billingResult.getDebugMessage());
            return;
        }

        Purchase selected = null;
        for (Purchase purchase : purchases) {
            if (purchase.getProducts().contains(PRODUCT_ID)) {
                selected = purchase;
                break;
            }
        }
        if (selected == null) {
            clearPurchase(call);
            call.reject("Google Play returned a purchase that was not Inkbound Premium.");
            return;
        }

        clearPurchase(call);
        call.resolve(purchaseToJs(selected));
    }

    @PluginMethod
    public void restore(PluginCall call) {
        whenReady(call, () -> {
            QueryPurchasesParams params = QueryPurchasesParams.newBuilder()
                .setProductType(BillingClient.ProductType.SUBS)
                .build();
            billingClient.queryPurchasesAsync(params, (billingResult, purchases) -> {
                if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                    call.reject("Google Play could not restore purchases: " + billingResult.getDebugMessage());
                    return;
                }
                JSArray restored = new JSArray();
                if (purchases != null) {
                    for (Purchase purchase : purchases) {
                        if (purchase.getProducts().contains(PRODUCT_ID)) restored.put(purchaseToJs(purchase));
                    }
                }
                JSObject result = new JSObject();
                result.put("purchases", restored);
                call.resolve(result);
            });
        });
    }

    @PluginMethod
    public void acknowledge(PluginCall call) {
        String purchaseToken = call.getString("purchaseToken", "");
        if (purchaseToken.isEmpty()) {
            call.reject("A Google Play purchase token is required.");
            return;
        }
        whenReady(call, () -> {
            AcknowledgePurchaseParams params = AcknowledgePurchaseParams.newBuilder()
                .setPurchaseToken(purchaseToken)
                .build();
            billingClient.acknowledgePurchase(params, billingResult -> {
                if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                    call.resolve();
                } else {
                    call.reject("Google Play could not acknowledge the purchase: " + billingResult.getDebugMessage());
                }
            });
        });
    }

    @PluginMethod
    public void manage(PluginCall call) {
        openUri(
            call,
            "https://play.google.com/store/account/subscriptions?sku=" + PRODUCT_ID + "&package=" + PACKAGE_NAME,
            "Google Play subscription management could not be opened."
        );
    }

    @PluginMethod
    public void openExternal(PluginCall call) {
        String url = call.getString("url", "");
        if (url.isEmpty() || (!url.startsWith("https://") && !url.startsWith("http://"))) {
            call.reject("A valid secure billing URL is required.");
            return;
        }
        openUri(call, url, "The subscription management page could not be opened.");
    }

    private void openUri(PluginCall call, String url, String errorMessage) {
        onMainThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                getActivity().startActivity(intent);
                call.resolve();
            } catch (Exception error) {
                call.reject(errorMessage, error);
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        onMainThread(() -> {
            if (connecting) finishConnection(connectionGeneration, "Google Play Billing was interrupted. Reopen Inkbound to try again.");
            connectionGeneration += 1;
            PluginCall call = pendingPurchaseCall;
            if (call != null) {
                if (purchaseLaunched) {
                    clearPurchase(call);
                    call.reject("The purchase result was interrupted. Reopen Inkbound and use Restore purchase.");
                } else {
                    rejectBeforeLaunch(call, "Google Play Billing was interrupted. Reopen Inkbound to try again.");
                }
            }
            if (billingClient != null) billingClient.endConnection();
            billingClient = null;
        });
        super.handleOnDestroy();
    }

    private JSObject purchaseToJs(Purchase purchase) {
        JSObject result = new JSObject();
        result.put("purchaseToken", purchase.getPurchaseToken());
        result.put("purchaseState", purchase.getPurchaseState());
        result.put("acknowledged", purchase.isAcknowledged());
        result.put("pending", purchase.getPurchaseState() == Purchase.PurchaseState.PENDING);
        result.put("purchased", purchase.getPurchaseState() == Purchase.PurchaseState.PURCHASED);
        result.put("canceled", false);
        return result;
    }
}
