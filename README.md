# Grocery List

A grocery list a household can share, so two people shop off one list that updates on both phones.

## What it is

Make a list, and it sorts itself into aisles as you type. Share it with a link or a QR code, the other person taps it once, and you're connected. From then on, whatever either of you adds or checks off shows up on the other phone. No account, no sign-up, ever. Clear what you crossed off whenever you like, with undo, and the list keeps its shape for next time.

## Who it's for

Anyone who runs a household off a shared list and is tired of the texts, the duplicate milk, and the apps that make you make an account first.

## How to get it

Free on the [App Store](https://apps.apple.com/us/app/id6779417031) and [Google Play](https://play.google.com/store/apps/details?id=com.joshapproved.grocerylist), no account, nothing to sign up for. One link picks the right store for your phone: [joshapproved.com/apps/grocery-list](https://joshapproved.com/apps/grocery-list).

Or run it locally, see below.

## Run it locally

```
git clone https://github.com/josh-approved/grocery-list.git
cd grocery-list
npm install
npm run ios        # or: npm run android, or: npx expo start
```

Requires Node and the Expo tooling (plus Xcode for the iOS simulator, or Android Studio for the Android emulator).

## Privacy

We never see your lists or kits. When you share a list, changes pass between your phones end-to-end encrypted, through free public infrastructure we don't run and can't read. No accounts, no ads, and we don't track what you do.

Four things to know:

- **In version 1.0.15 and earlier, sharing a list shares all of your kits.** Everyone on the list gets your whole kit collection and you get theirs. Those versions pass kits on to anyone else they share a list with, so yours can reach people you never shared with. From version 1.1.0 a kit goes only to the list it's on, or stays just yours. Kits you already have when you update go on the list you share. If you share several, each list gets a copy of every kit. If someone on a list still has an older version, their phone can pass the list's kits on.
- **Files exported from version 1.0.15 or earlier hold the key to every shared list in them.** Anyone who has one of those files can open those lists, change them, and get the kits on them, even after you update the app. [PRIVACY.md](PRIVACY.md#files-you-export) says what you can do.
- **The app checks for updates each time it starts.** That goes to Expo, which makes the update tool, with a random ID for your copy of the app and, if the last start failed, part of the error message. It lets us send a fix without waiting for the store.
- **On Android, scanning a share code uses Google's scanner.** The picture stays on your phone, but the scanner tells Google your phone model, a random ID and how well it's working. Like any connection, it also shows Google your internet address.

[PRIVACY.md](PRIVACY.md) has the rest, including the other companies involved.

## License

MIT, see [LICENSE](LICENSE).

## Feedback

Email [feedback@joshapproved.com](mailto:feedback@joshapproved.com). No ads, no subscriptions, no data harvest. If it's worth a few dollars to you, there's an optional tip jar in the app.
