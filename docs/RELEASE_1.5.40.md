# Higo 1.5.40 (72)

Android app bundle for manual Play Console submission. Application ID: com.higoapp.ve, min SDK 24, target SDK 36. No store publication or web deployment is performed by the build.

## Included improvements

- Retains all verified changes from Higo 1.5.39 (71), including vehicle markers for passenger and driver, satellite navigation, tracking, route recovery, arrival instructions, BCV conversion, and passenger payment method selection (Pago Móvil, Efectivo, Binance).
- Higo Pay: deadline-bounded profile and data reads; independently loading plans, travel and payment history; explicit retry/error states rather than permanent loading.
- BCV: shared rate request with a 7-second timeout, cancellation, retry after failure and protection against stale quotes used for current conversion. Existing payment and membership rules remain unchanged.
- Restored driver sessions resolve the verified account role and enter the driver dashboard automatically; preserve explicit routes and session validation. Profile lookup error offers retry rather than defaulting to passenger.
- Driver header: QR, Higo Pay, stats and logout in a responsive shared toolbar below the native status bar; accessible 44px touch targets and safe-area fallback.

## Verification

Release base: fbb552d01850e777f0beba36d917b56171340e59 (PR #205), includes the entire 1.5.39 release and both new correction commits. Quality Gate 51629690055 passed at that base. This release updates the Android version and the corresponding static version assertions, runs the full regression suite and dedicated recovery/entry tests, builds with production settings, and verifies the original signing certificate, package, version, bundled features and resource integrity. Real-device validation of driver entry, top controls and Higo Pay/BCV recovery remains pending.
