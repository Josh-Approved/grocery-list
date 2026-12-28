# Privacy

Your lists and kits are stored on your phone. There are no accounts and no sign-in, and we don't track what you do. On Android, Google's scanner tells Google how it's working when you scan a share code.

Some things do leave your phone. Sharing a list sends that list to the people you share it with. It can send them kits too: in version 1.0.15 and earlier all of them, from version 1.1.0 the ones that are on that list. A few other companies are involved in running the app. This page covers both.

## Sharing a list

When you share a list with someone, the two phones keep each other up to date by passing small encrypted messages back and forth.

- **No account, ever.** Sharing is a link or a QR code. Nobody signs up for anything.
- **When sharing starts.** From version 1.1.0, when you tap Send link, Copy or Show the code on a list's share screen. Opening that screen, or scanning from it, sends nothing. In version 1.0.15 and earlier, sharing starts as soon as you open a list's share screen, before you send the link, and even if you only open it to scan someone's code. A locked copy of the list goes to the relays then, and in those earlier versions one of all your kits.
- **Anyone with the link can join.** Whoever has the link or QR code can see that list and change it, and the link doesn't expire. Send it only to people you want on the list. The app you send it with may be able to see the link too. From version 1.0.13, the link uses a joshapproved.com address, so it opens a page on our site if the app isn't installed. The part that unlocks the list comes after the # and is never sent to us.
- **Kits can go too.** Which ones depends on your version of the app, as described under "Your kits" below.
- **We don't run a server.** The messages travel through free, public servers called relays. We don't own, operate, or pay for them.
- **The relays can't read your lists or kits.** Each message is locked (end-to-end encrypted) so that only phones with the list's link can open it. The relays can see your phone's internet address, when it connects, when a message is sent and how big it is, and random labels that stay the same for your phone and that list.
- **A scrambled copy waits in between.** Your lists and kits are always held on the phones. So a change can reach a phone that was closed when you made it, the relays also keep the latest scrambled copy of the list, and of the kits, from each phone. Those copies stay there, unreadable, until newer ones replace them or the relay clears them out. We don't control how long that takes.

## Your kits

**From version 1.1.0,** a kit is in one place: on one shared list, or just yours.

- **A kit on a shared list goes to everyone on that list.** If anyone on it changes or deletes the kit, that happens for all of them.
- **A kit that is just yours isn't sent to anyone.** That holds for as long as you have version 1.1.0 or later. If you put version 1.0.15 or earlier back on your phone, it sends the kits it knows to every list you share, as described below. Kits you add from an exported file start out that way. If a kit was on a shared list before, the app tells that list the kit is gone, but not what's in it. People who had it may still have a copy, and a phone on version 1.0.15 or earlier can pass its copy on.
- **When you update,** kits you had go on the list you share. If you share several, each list gets its own copy, because the people on them had those kits already. If you share none, your kits are just yours.
- **New kits start out just yours, with one exception.** If you had kits and shared exactly one list when you updated, new kits start on that list for as long as it's the only one you share. You can move a kit at any time.
- **If someone on the list still has version 1.0.15 or earlier,** their phone passes that list's kits on, as described next.
- **When you delete a shared list,** the kits on it stay on your phone, just yours. If the same kit is also on another list you share, it stays only there.
- **What you last did on a list you delete still goes to the others.** The app adds it to what they have by then and sends that. If it can't tell whether they still want an item, it leaves the item out. Until this has gone out, the app keeps a copy of the list and its kits, and the list's key. After 14 days it stops trying and removes them the next time it starts or connects.

**In versions 1.0.4 to 1.0.15,** sharing or joining a list shares your whole kit collection:

- **Everyone on the list gets all of your kits,** not only the ones you use with that list. You get all of theirs.
- **Kits get passed on.** The kits you receive also go to everyone else you share a list with. So a kit can reach people its owner never shared anything with.
- **Edits and deletes happen for everyone.** If anyone who has a kit changes or deletes it, that happens for the others too.
- **Kits you add from an exported file are shared the same way.**

Versions before 1.0.4 don't have kits and ignore them.

## Files you export

If you export your lists and kits, the app hands a single file to the system share sheet and you choose where it goes. The file isn't encrypted, so anyone who has it can read what's in it. Version 1.0.15 and earlier export your lists, without kits. From version 1.1.0 the app exports your lists and kits, and leaves out share links and list keys.

**Files exported from version 1.0.15 or earlier hold the key to every shared list in them.** Anyone who has such a file can open those lists, change them, and get the kits that are sent to them. Updating the app doesn't change files you've already made, and the keys in them keep working.

If you aren't sure where an old file went:

1. Ask everyone on the list to keep any file they export private, and to update to version 1.1.0 or later once it's out. Until they update, every new file they export holds the keys again.
2. For every shared list that was in the file, have one person choose Duplicate, then share the copy with the people who should have it. The copy has "(copy)" after its name, and nothing is crossed off. A list counts as shared if it shows as shared, or if anyone on 1.0.15 or earlier ever opened its share screen.
3. Everyone deletes the old list, on every phone that has it. Don't open its old link again: that brings the old list back and shares what you put on it with anyone using the old file.

Once that's done for every shared list in the file, whoever has it gets nothing you add from then on. Until then, the kits on that list can still reach them, and in version 1.0.15 and earlier all of your kits. It can't take back what they already have. The file still shows what was in it, and the relays may still hold a locked copy of the old list and your kits, as last sent, which the old key opens until the relay clears it out. If you no longer need an old file, delete it.

## Where else your data can go

- **In your own iCloud or Android backup, if you have it on.** Like any app, this app's data is included in the device backup your platform makes for you. That backup is yours. It runs on your account, which you control. We don't operate it and can't see it.
- **Through Siri, if you add items by voice (iOS only).** When you ask Siri to add something, Apple handles the listening and the speech-to-text, the same as any other Siri request, so what you say goes to Apple under Apple's privacy policy rather than ours. Siri hands the app the finished text, and the item is stored on your phone like a typed one. So Siri can offer your lists by name, their names are shared with iOS on your phone, even if you never use the voice feature. We never see or receive any of it. There is no equivalent on Android.
- **A label on the links in More from Josh Approved.** Those links pass through joshapproved.com on the way to the App Store or Google Play, and they carry the name of this app so the stores can count, in total, how many installs our apps send each other. The label names this app, never you, and the app records nothing about the tap.

## Other companies involved

- **Expo, for app updates.** Expo makes the update tool built into the app. It lets us send a fix straight to your phone, without waiting for the store. Each time the app starts, it asks Expo's servers whether there's an update. Expo receives your internet address, the app version, whether you're on iPhone or Android, and a random ID created for your copy of the app. If the app failed to start last time, Expo also gets part of the error message. Your lists and kits aren't part of this check. Expo says it doesn't use this for advertising or combine it with data from other apps.
- **Google, when you scan a share code on Android.** The app uses Google's barcode reader. The picture stays on your phone. The reader tells Google how it's working: your phone model and system version, the app's name and version, a random ID, details such as the picture size, and its speed and errors. Like any connection, it also shows Google your internet address. There's no setting to turn that off. On iPhone, Apple's scanner does this job on the phone.
- **Apple or Google, for tips and ratings.** The app contacts their store when you open Support, to show the tip amounts, and when it asks if you'd like to rate it. They handle any payment or review. We never see your card details.
- **The public relays, if you share or join a list.** What they can see is described above.

## What we hold

We don't have your lists or your kits, and we can't read them. What we do have is the feedback people email us, and what Apple and Google show every developer (and Expo): totals, such as how many people installed an app, plus crash reports, tips and reviews.

A feedback email comes from your own mail app, so we get your address and whatever you wrote. It includes your app version, phone model, system version, language, and the time. If you're reporting a bug, it also includes a short technical log unless you turn that off. The app leaves what's in your lists out of that log, and you can read it before you send it.

We don't sell any of this, and there are no ads.

## Questions

Email [feedback@joshapproved.com](mailto:feedback@joshapproved.com). The source code is public at https://github.com/josh-approved/grocery-list.
