# Blift mobile app (Expo, React Native)

The onboarding from the v11 design, screen for screen. It has 14 steps: welcome loop, style deck, founders' proof, stores, shopping, model try-on, save (sign in), photo, proportion and colour, fit, feel, dressing you, and the result.

## Run

```sh
pnpm install
cd apps/mobile
pnpm start               # Expo dev server
pnpm export:web          # static web preview in dist-web/ (open with ?step=shop to jump to a screen)
pnpm typecheck
```

Without `EXPO_PUBLIC_API_URL` the app runs in **demo mode**, which is the v11 prototype. It uses drawn items, "Simulate browsing", and the founders' sample results. With it set, the app talks to `apps/api`.

Sharing into Blift needs a development build (`npx expo run:android` / `run:ios`), not Expo Go. The share extension comes from `expo-share-intent`.

| Setting | What it does |
| --- | --- |
| `EXPO_PUBLIC_API_URL` | API base address, e.g. `https://stylist-dev-api.….azurecontainerapps.io` |
| `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`, `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` | Google sign-in (native SDK). Setup: [docs/mobile-sign-in.md](../../docs/mobile-sign-in.md). Without them, "Continue with Google" opens the access-code field. |

Put them in `apps/mobile/.env.local` (git ignores it). None of them are secrets.

## How shopping works on a phone

1. **Open a store.** On Go shopping, the store buttons call `POST /v1/clicks`. The phone's browser then opens `/go/:id`, which redirects to the store with our affiliate ID.
   - The link opens in the store's own app when it is installed.
   - Nothing opens inside Blift. Amazon's mobile app policy and Google Play's webview rule both forbid that.
2. **Share a piece back to Blift** from the store's share sheet, or copy its link and tap "Paste a product link".
   - `POST /v1/products/resolve` reads the page's preview tags. These are the same tags a messaging app reads for a link preview.
   - It returns the title, photo, price and slot (Top, Bottom, Layer, Shoes, or a dress).
3. **Buy** on the result calls the same click route with the product link. The click ID travels as the network sub-ID. Networks report sales to `GET /v1/affiliate/postback`.

Myntra is shown in the store grid as "Coming soon" and every Myntra link is refused. Its affiliate programs mostly don't count orders placed in the Myntra app.

## Before a public launch

- **Photos:** see [assets/img/PHOTOS.md](assets/img/PHOTOS.md) for which file shows where; replace a photo by saving over it.
- **Model photos:** upload them with `ENV=dev infra/scripts/40-model-photos.sh`. The defaults are the v11 sample photos.
- **Affiliate IDs:** these are placeholders until the store and network deals are signed; links open untracked until then. When the IDs arrive, set `AMAZON_ASSOCIATE_TAG`, `FLIPKART_AFFID`, `AJIO_DEEPLINK_TEMPLATE` and `AFFILIATE_POSTBACK_TOKEN` on the API.
- **Check the links:** run `npx tsx scripts/test-affiliate.mts <API URL> [postback token]`.
- **Test orders:** place one real test order per store through Buy. Each should show as pending in that network's dashboard.
