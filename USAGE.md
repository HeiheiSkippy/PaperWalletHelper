# PaperWallet Helper usage guide

[한국어](USAGE.ko.md)

## 1. The Offline app and the Online app

Air-gapped signing with paper wallets takes two devices: you install the Offline app on one and the Online app on the other.

| | Offline app (PaperWallet Helper Offline) | Online app (PaperWallet Helper Online) |
|---|---|---|
| Device | A spare device with every external connection cut off | Your everyday phone |
| Android | 9 or later | 14 or later |
| What it does | Reviews transactions and signs them with the private key QR | Adds public addresses, shows balances and transaction history, creates transactions, broadcasts them, collects MOVN |
| Private keys | Scanned only at signing time, never stored | Never handled |
| Network permission | None | Yes |

## 2. Preparing the devices and installing the apps

### Offline app device

1. Pick the Android device you will use for the Offline app. It must meet all of the following:
   - A spare device you are not using and can factory reset
   - Android 9 or later
   - Never rooted, running stock firmware with no custom ROM
   - Not a used device or any device with an unknown history
2. Remove the SIM card and memory card.
3. Factory reset the device.
4. During initial setup, connect to Wi-Fi (not public Wi-Fi such as at a café or airport) and skip signing in to a Google account.
5. Set a screen lock (PIN, pattern, password, or biometrics).
6. In the device settings, turn off "Display over other apps" for every app that has it on.
7. In the default browser, such as Chrome or Samsung Internet, type [`github.com/HeiheiSkippy/PaperWalletHelper/releases`](https://github.com/HeiheiSkippy/PaperWalletHelper/releases) directly into the address bar.
8. Download the Offline app APK from the Releases page.
9. Once the download is finished, turn on airplane mode and turn off Wi-Fi, Bluetooth, NFC, and every other external connection.
10. Install the downloaded Offline app APK. If "Install unknown apps" appears, tap Allow.
11. After installing, open "Install unknown apps" in the device settings and set every app to not allowed.

**Notes**

- Wi-Fi is used only to download the Offline app APK. Do not install or update any other app while connected.
- This device does not use a Google account, so there is no need to sign in. If the browser suggests signing in or turning on sync when you first open it, decline.
- Type the address directly instead of searching for it. When the page opens, check that the address bar starts with `github.com/HeiheiSkippy/PaperWalletHelper`.
- Do not turn on developer options.
- Transferring the APK by connecting the phone to a PC is not recommended. The PC may be infected.
- From then on, keep every external connection on the Offline app device cut off. Do not connect it over USB in any mode that can transfer data either.

### Online app device

1. Use the device you normally keep online.
2. It must have a screen lock (PIN, pattern, password, or biometrics) set.
3. In a browser such as Chrome or Samsung Internet, go to [`github.com/HeiheiSkippy/PaperWalletHelper/releases`](https://github.com/HeiheiSkippy/PaperWalletHelper/releases).
4. Download the Online app APK from the Releases page.
5. Install the downloaded Online app APK. If "Install unknown apps" appears, tap Allow.
6. After installing, open "Install unknown apps" in the device settings and set every app to not allowed.

**Notes**

- When the page opens, check that the address bar starts with `github.com/HeiheiSkippy/PaperWalletHelper`.
- During installation, Google Play Protect may ask whether to send the app for scanning. You can send it; installation may take a little longer while it is scanned. Not sending it has no effect on installing or using the app.
- Always download both apps directly from the Releases of `https://github.com/HeiheiSkippy/PaperWalletHelper`. Do not accept APKs passed along any other way.
- The apps have no in-app update notice. Check GitHub Releases for new versions and download them from there. To be notified of new versions, sign in to GitHub and choose Watch → Custom → Releases on this repository.

## 3. Sending with an air-gapped signature

An air-gapped send takes three stages:

1. Create an unsigned transaction in the Online app
2. Scan the transaction into the Offline app and sign it
3. Scan the signed transaction into the Online app and broadcast it to the network

Here is a concrete example.

### Goal: send 3 MOVN from paper wallet A

Before you start: send some BNB to paper wallet A to pay for gas.

#### Stage 1: Create an unsigned transaction in the Online app

1. In the Online app, you can start a send in either of two ways:
   - Tap Check balance on the home screen, scan paper wallet A's public address QR, then tap Send.
   - In Registered addresses on the home screen, tap paper wallet A to expand it, then tap Send.
2. Under Asset, choose MOVN.
3. Paste the recipient address, or tap QR and scan the recipient address QR.
4. Enter the amount of MOVN to send.
5. Tap Create transaction.
6. The unsigned transaction QR appears, with the transaction details listed below it: from address, to address, amount, max network fee, and so on.

#### Stage 2: Scan the transaction into the Offline app and sign it

1. In the Offline app, tap Load transaction. When the camera opens, scan the transaction QR on the Online app screen.
2. Check that the transaction details the Offline app shows are correct, then tap Sign transaction.
3. Scan paper wallet A's private key QR with the camera.
4. The signed transaction QR appears.

#### Stage 3: Scan the signed transaction into the Online app and broadcast it

1. In the Online app, tap Load signed transaction and scan the QR the Offline app generated.
2. Review the transaction details and tap Broadcast transaction.
3. Once the broadcast succeeds, the transaction ID appears on the screen. You can use it to check the result on a block explorer such as BscScan.

**Notes**

- You can also use the Online app on its own as a watch-only wallet by adding public addresses.
- The Online app does not create a transaction whose from and to addresses are the same.
- For BTC/BMB, if the wallet holds UTXOs received in batch transactions such as mining pool payouts, scanning the whole transaction QR can take a long time.
- BTC/BMB change goes back to the sending paper wallet's address.

## 4. Collect MOVN

Collect MOVN gathers the MOVN of several 10MO wallets into one collection wallet. A 10MO wallet is a paper wallet that receives the MOVN airdrop, and the collection wallet is an EVM paper wallet that receives the gathered MOVN.

Once each 10MO wallet has approved the collection wallet to use its MOVN (registration), every later collection is signed with the collection wallet's private key QR alone.

Before you start: send some BNB to the collection wallet to pay for gas. About 0.0001 BNB per 10MO wallet is recommended. The collection wallet tops up the 10MO wallets' gas when they are registered.

### Goal 1: register two 10MO wallets with the collection wallet

#### In the Online app

1. Tap Collect MOVN on the home screen.
2. Tap Register wallets.
3. Tap Scan QR and scan the collection wallet's public address QR.
4. Tap Scan QR and scan 10MO wallet 1's public address QR.
5. Tap Add another and scan 10MO wallet 2's public address QR.
6. Tap Continue.
7. Check the addresses of the wallets to register and the BNB the collection wallet pays, then tap Next.
8. The transaction QR appears.

#### In the Offline app

1. Tap Load transaction and scan the transaction QR on the Online app. If the QR keeps changing across several frames, keep the camera on it until all of them are read.
2. Check that the collection wallet address in the transaction details matches the public address of the collection wallet you prepared.
3. Tick "I understand how this smart contract works".
4. Scroll to the end and tap Sign.
5. Scan the collection wallet's private key QR.
6. Scan the private key QRs of 10MO wallet 1 and 10MO wallet 2, one after the other.
7. The signed transaction QR appears.

#### In the Online app

1. Tap Load signed transaction and scan the QR on the Offline app.
2. Review the transaction details and tap Broadcast transaction.
3. The first time you register, authenticate with the device once more.
4. On the completion screen, tap OK. The collection wallet and the two 10MO wallets are saved in the app as one group.

### Goal 2: collect the MOVN of two 10MO wallets into the collection wallet

#### In the Online app

1. Tap Collect MOVN on the home screen and authenticate with the device.
2. Tap Collect on the group.
3. Check the amount to collect from each 10MO wallet and tap Next. Each amount starts filled with the wallet's whole balance.
4. The transaction QR appears.

#### In the Offline app

1. Tap Load transaction and scan the transaction QR on the Online app.
2. Review the transaction details, scroll to the end and tap Sign.
3. Scan the collection wallet's private key QR. The 10MO wallets' private keys are not needed.
4. The signed transaction QR appears.

#### In the Online app

1. Tap Load signed transaction and scan the QR on the Offline app.
2. Review the transaction details and tap Broadcast transaction.
3. On the completion screen, tap OK.

### Goal 3: revoke 10MO wallet 1's approval

#### In the Online app

1. Tap Collect MOVN on the home screen and authenticate with the device.
2. Tap View wallets on the group, then tap 10MO wallet 1.
3. Tap Revoke.
4. Check that the approved address is the collection wallet and tap Next.
5. The transaction QR appears.

#### In the Offline app

1. Tap Load transaction and scan the transaction QR on the Online app.
2. Check the address of the approval to revoke, scroll to the end and tap Sign.
3. Scan 10MO wallet 1's private key QR. If 10MO wallet 1 is short of gas and the collection wallet tops it up, scan the collection wallet's private key QR first, then 10MO wallet 1's.
4. The signed transaction QR appears.

#### In the Online app

1. Tap Load signed transaction and scan the QR on the Offline app.
2. Review the transaction details and tap Broadcast transaction.
3. The revocation completion screen appears. If you no longer use this 10MO wallet for collecting, tap Remove from group.

### Approval history

You can look up on the blockchain the MOVN approvals a 10MO wallet has given, and revoke them.

1. Tap Collect MOVN on the home screen, then tap Approval history.
2. Tap Scan QR and scan the 10MO wallet's public address QR.
3. Approvals to the collection wallets registered in this app are listed. Tap Revoke to revoke one in the same order as Goal 3.
4. For approvals not registered in this app, tap See all approvals (BscScan) to find them. Copy the approved address (Approved Spender), then tap Enter the approved address to revoke it. In this case the gas cannot be topped up, so the 10MO wallet needs some BNB of its own for gas.

**Notes**

- Rename, Add a wallet, Revoke all approvals and Delete group are in the menu (⋮) at the top right after tapping View wallets on the group. Delete group appears only after the approvals of all the group's 10MO wallets have been revoked.
- Revoke all approvals in the group screen's menu (⋮) revokes the approvals of every 10MO wallet in the group at once. If you skip a 10MO wallet's private key QR while signing, that wallet's approval is not revoked, and the BNB topped up to it for gas may already have been sent. Check each wallet's result on the completion screen.
- A group can hold up to 10 10MO wallets. If you have more, you can add them by creating a new group with the same collection wallet.
- The approval has no limit. With a limit, every 10MO wallet would have to approve again with its private key each time the limit ran out; approving without a limit lets you keep collecting with the collection wallet's private key alone. In return, if the collection wallet's private key leaks, the MOVN of the approved 10MO wallets can be moved as well, so keep the collection wallet's paper wallet as safe as the 10MO wallets, and revoke the approvals when you stop collecting.
- The group list is stored encrypted on this phone only and is not backed up. Uninstalling the app or removing the phone's screen lock loses the list. If you register again with the same collection wallet, 10MO wallets approved with this app and not revoked are registered without signing the approval again.
- Uninstalling the app or losing the list does not remove the approvals recorded on the blockchain. Approvals the app does not find can be checked on BscScan and revoked by entering the approved address yourself.
- Leaving the screen while broadcasting stops the broadcast, but if the app has not been closed you can come back and continue. If the app is closed, the transactions already sent are processed as they are, and the remaining MOVN has to be collected again.
- If any of the three nodes does not respond, no new transaction is created. Try again in a moment.

## 5. Precautions

- Keep every external connection on the Offline app device cut off, and do not install any other app on it.
- Even if you followed the Offline app setup exactly, if the device has connected to anything even once since installation, it is safest to treat every paper wallet scanned on it as having a leaked private key.
- While scanning a private key QR, make sure no one else, and no camera such as CCTV, can see the screen or the paper wallet.
- Do not keep BTC and BMB at the same address. Assets on the unintended chain could be sent, and the Offline app cannot check this for you.
- Never scan a private key QR with the Online app. The Online app does not need private keys.
