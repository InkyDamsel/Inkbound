import Foundation
import Capacitor
import StoreKit
import UIKit

/**
 * Native StoreKit 2 bridge for the forthcoming Inkbound+ iOS subscriptions.
 *
 * SAFETY:
 * - This plugin NEVER writes Firebase entitlements.
 * - A locally verified StoreKit transaction is only evidence for the server;
 *   the Firebase backend must verify Apple's signed JWS before granting access.
 * - Never finish a transaction in purchase() or restore(). The JavaScript
 *   adapter must finish it only after canonical server verification succeeds.
 * - The iOS Premium purchase adapter remains disabled pending a verified
 *   App Store Server implementation and explicit owner launch approval.
 */
@available(iOS 15.0, *)
@objc(InkboundStoreKitPlugin)
public final class InkboundStoreKitPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "InkboundStoreKitPlugin"
    public let jsName = "InkboundStoreKit"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "prices", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purchase", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recover", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finish", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "manage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openExternal", returnType: CAPPluginReturnPromise)
    ]

    // These IDs must match the App Store Connect subscription group's products.
    // They are independent of Google Play's product/base-plan identifiers.
    private let productsByPlan: [String: String] = [
        "monthly": "com.inkydameinteractive.inkbound.premium.monthly",
        "annual": "com.inkydameinteractive.inkbound.premium.annual"
    ]

    @objc public func prices(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                let products = try await Product.products(for: Array(productsByPlan.values))
                var prices: [String: String] = [:]
                for (plan, productId) in productsByPlan {
                    if let product = products.first(where: { $0.id == productId }),
                       product.type == .autoRenewable {
                        prices[plan] = product.displayPrice
                    }
                }
                call.resolve(["prices": prices])
            } catch {
                call.reject("Apple subscription prices are temporarily unavailable.")
            }
        }
    }

    @objc public func purchase(_ call: CAPPluginCall) {
        guard let plan = call.getString("plan"),
              let productId = productsByPlan[plan],
              let accountTokenValue = call.getString("appAccountToken"),
              let accountToken = UUID(uuidString: accountTokenValue)
        else {
            call.reject("A valid plan and server-issued account token are required.")
            return
        }

        Task { @MainActor in
            do {
                let products = try await Product.products(for: [productId])
                guard let product = products.first(where: { $0.id == productId }),
                      product.type == .autoRenewable else {
                    call.reject("This Apple subscription plan is not available.")
                    return
                }

                let result = try await product.purchase(options: [.appAccountToken(accountToken)])
                switch result {
                case .success(let verification):
                    guard case .verified(let transaction) = verification,
                          transaction.productID == productId,
                          transaction.appAccountToken == accountToken,
                          transaction.revocationDate == nil else {
                        call.reject("Apple could not verify the completed subscription purchase.")
                        return
                    }
                    // Deliberately do not call transaction.finish() here.
                    call.resolve([
                        "status": "purchased",
                        "productId": transaction.productID,
                        "transactionId": String(transaction.id),
                        "signedTransactionInfo": verification.jwsRepresentation
                    ])
                case .pending:
                    call.resolve(["status": "pending"])
                case .userCancelled:
                    call.resolve(["status": "canceled"])
                @unknown default:
                    call.reject("Apple returned an unsupported subscription outcome.")
                }
            } catch {
                call.reject("The Apple subscription purchase could not be completed.")
            }
        }
    }

    @objc public func restore(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                try await AppStore.sync()
                var transactions: [[String: String]] = []
                for await verification in Transaction.currentEntitlements {
                    guard case .verified(let transaction) = verification,
                          productsByPlan.values.contains(transaction.productID),
                          transaction.revocationDate == nil,
                          let expiry = transaction.expirationDate,
                          expiry > Date() else {
                        continue
                    }
                    // App Account ownership must be revalidated by Firebase.
                    // Never grant Premium merely because a device has the receipt.
                    transactions.append([
                        "productId": transaction.productID,
                        "transactionId": String(transaction.id),
                        "signedTransactionInfo": verification.jwsRepresentation
                    ])
                }
                call.resolve(["transactions": transactions])
            } catch {
                call.reject("Apple could not restore subscriptions right now.")
            }
        }
    }

    // Non-interactive recovery of unfinished transactions after app restart.
    // Unlike Restore Purchases this NEVER invokes AppStore.sync(), so it cannot
    // display an Apple Account sign-in prompt in the background.
    @objc public func recover(_ call: CAPPluginCall) {
        Task { @MainActor in
            var transactions: [[String: String]] = []
            for await verification in Transaction.unfinished {
                guard case .verified(let transaction) = verification,
                      productsByPlan.values.contains(transaction.productID),
                      transaction.revocationDate == nil,
                      let expiry = transaction.expirationDate,
                      expiry > Date() else {
                    continue
                }
                transactions.append([
                    "productId": transaction.productID,
                    "transactionId": String(transaction.id),
                    "signedTransactionInfo": verification.jwsRepresentation
                ])
            }
            call.resolve(["transactions": transactions])
        }
    }

    @objc public func finish(_ call: CAPPluginCall) {
        guard let raw = call.getString("transactionId"),
              let id = UInt64(raw) else {
            call.reject("A verified transaction ID is required.")
            return
        }
        Task {
            for await verification in Transaction.unfinished {
                guard case .verified(let transaction) = verification,
                      transaction.id == id,
                      productsByPlan.values.contains(transaction.productID) else {
                    continue
                }
                await transaction.finish()
                call.resolve()
                return
            }
            // A transaction can already be finished (e.g., after a retry).
            // Do not synthesize receipt verification or entitlement here.
            call.resolve()
        }
    }

    // Open the external billing provider for an existing cross-platform
    // subscription. New native iOS digital purchases always use StoreKit.
    @objc public func openExternal(_ call: CAPPluginCall) {
        guard let value = call.getString("url"),
              let url = URL(string: value),
              url.scheme == "https",
              let host = url.host?.lowercased(),
              ["billing.stripe.com", "play.google.com", "apps.apple.com"].contains(host) else {
            call.reject("Only the original verified subscription provider can manage billing.")
            return
        }

        Task { @MainActor in
            UIApplication.shared.open(url, options: [:]) { opened in
                if opened { call.resolve() }
                else { call.reject("Could not open subscription management.") }
            }
        }
    }

    @objc public func manage(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let scene = UIApplication.shared.connectedScenes
                .compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive }) else {
                call.reject("Open Inkbound on an iPhone or iPad to manage your subscription.")
                return
            }
            do {
                try await AppStore.showManageSubscriptions(in: scene)
                call.resolve()
            } catch {
                call.reject("Apple subscription management could not be opened.")
            }
        }
    }
}
