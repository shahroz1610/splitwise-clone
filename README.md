# Splitwisely — a personal Splitwise clone

Track shared expenses in as many groups as you like: add people, log expenses with five split methods,
see who owes whom (with **simplify debts**), record settle-up payments, and browse activity and spending charts.

Built with Next.js (App Router), Tailwind CSS, Recharts and Supabase (Postgres and Storage).

## Features

- **Groups** — the home screen lists your groups with your balance in each and an overall total per currency
  (different currencies are never added together). Each group has its own people, currency and settings.
- **Invite links** — anyone in a group can copy its link under **Group**, or replace it there, which stops the old one working.
- **Expenses** — description, amount, who paid (one person, or several who each paid part), date, category, notes. Split **equally**, by **exact amounts**,
  **percentages**, or **shares**, with a live per-person preview and a button that shares
  out what's left of an exact or percent split. Amounts can be typed as `1,250.00` or `1.250,00`,
  or as a sum like `12.50 + 8 * 2`. Edit and delete. Search and filter by category/person.
- **Split by item** — choose **By item** and add what's on the bill: a name, an amount, and a tap on whoever had it. Several people on an item share it
  equally. Tax, tip and a discount are shared in proportion to what each person's items come to. The amount of the expense is what all of that adds up to. If you had
  already typed one, it says how much of it isn't in the items yet. Open the expense to see who had what. Up to 100 items. Not for money back, repeating expenses
  or the default split. Choosing another split later removes the items.
- **Everyone picks what they had** — open an expense that's split by item, choose **Let people pick what they had** and send the link. It works without an account: people say who they
  are, tick their items, see what they'd owe, and can change it later. Nothing in the group changes by that. You see who has picked and what nobody picked, and **Use these picks** opens
  the expense with them filled in, to look over and save. That ends the link. So do turning it off, deleting the expense and splitting it another way, and otherwise it stops
  after 14 days. If the bill changes meanwhile, an item with another name or another amount keeps its picks, but one with both counts as another item and loses them. Only people in the group can be chosen, so add anyone who's missing first.
- **Other currencies** — choose the currency next to the amount and enter everything as it's on the receipt. It looks up the exchange rate of that day, and shows what it comes to in
  the group's currency. Correct the rate, or the total to what your bank took. Both the original amount and the rate stay with the expense. [How it works](#expenses-in-other-currencies).
- **Asks before closing** — closing a form with something unsaved in it asks first, and so does opening something else in its place. That goes for a comment you haven't sent, too.
  With an expense, an import or a comment, reloading the page asks too.
- **Money back** — refunds, returned deposits and other income, shared the same way. Whoever received it owes the others their part,
  and it's taken off what the group spent.
- **Repeating expenses** — rent, internet, a cleaner: choose **Repeat** under **More options** when adding an expense, and it's added every week, every 2 weeks, every
  month or every year, on the right day where you are. Something from the 31st is on the last day of shorter months. **Repeating** above the expenses
  shows what's next, and is where to change or stop one. That's only ever about the ones still to come: expenses that are already there stay
  as they are, and can be changed or deleted one by one. If someone in it leaves the group, it's paused and says so until you choose who's in it
  now; the ones missed meanwhile aren't added later. What's due by now is always added before one is changed or stopped, or someone is removed.
  If that keeps failing, you can still stop it: it then asks first, and Activity says what's missing.
- **Comments** — talk about an expense where it is: open it to read and add comments. You can delete your own, for good.
- **Receipt photos** — up to five per expense, from the camera or your photos. They're made smaller before they're sent, and lose where they were
  taken. iPhone photos in HEIC format work where the browser can open them, such as in Safari. Removing a photo deletes it for good.
  The server takes files of up to 4 MB, 25 megapixels and 8,000 pixels on the longest side, which is more than the app sends.
- **Scan receipts** — add a photo of a receipt to an expense, or edit one that has a photo, and tap **Scan**. An AI service reads it and the form is filled in **by item**: items, tax, tip and
  discount, and for a new expense also the description and date if you haven't changed them. Nothing is saved until you've checked it, said who had what (tap who had all of it, then change
  single items) and saved. If the items don't come to the total on the receipt, it says by how much. What can't be read stays empty and is named. Off until you
  [set it up](#scanning-receipts).
- **Categories** — each group has its own list: add, rename and remove them under **Group → Categories**, with an icon and a colour.
  Expenses from a removed category move to General, which always stays.
- **Default split** — choose under **Group → Settings** how new expenses and money back start out: equally between some people, or by percentages or shares.
- **Balances** — total balance per person and a "who owes whom" list. **Simplify debts** toggle minimises the number
  of payments (greedy largest-debtor ↔ largest-creditor matching, at most _n − 1_ payments); off shows plain pairwise debts.
- **Settle up** — record a payment between two people; one-click "Settle" on any debt prefills it. Tap a payment in the list for its details, where it can be edited and deleted. If someone else changes what's owed while you're
  paying, the form says so and keeps the amount, because that's what you paid. It also says if the same payment was recorded meanwhile.
- **Pay off specific expenses** — tick what a payment is for, or tap **Settle this** in an expense's details. The expense then shows who has marked it as paid, and how much is
  still open. It's optional, and never changes a balance. [How it works](#paying-off-specific-expenses).
- **Pay with UPI** — in groups in Indian rupees, add your own UPI ID under **Group → Settings** if you like. Whoever settles up with you then sees it, with a button to copy it and a QR code
  with the amount filled in. The app doesn't handle the money: they pay in their own UPI app and record the payment here. [How it works](#paying-with-upi).
- **Notifications** — turn them on under **Group → Settings** on each device, and hear about it when someone adds, changes, deletes, restores or comments on something you're part of, or when an
  expense that repeats is added; never about what you did yourself. Tapping one opens it, and asks first if you have something unsaved open. Turn single groups off, or hide the details for a phone whose lock screen others can see.
  On an iPhone or iPad this needs the installed app (iOS 16.4 or newer): tap Share, then Add to Home Screen.
- **Live** — a group that's open follows what others do in it within about a second: expenses, payments, comments, picks and everything else. A form you're filling in keeps what you typed.
  Without that connection the app works as it does otherwise, and loads what's new when you come back to it.
- **Offline** — without a connection the installed app shows your groups as they were last loaded, says when that was, and takes new expenses, which are sent once there's a connection
  again. [How it works](#offline-use).
- **Reminders** — **Remind** next to what someone owes you in **Balances** sends them a notification with the amount, at most once in 24 hours. If they
  have no notifications for the group, it says so instead.
- **People** — in **Balances**: add, rename, delete (if they have no history, such as a comment or something deleted) or archive (**Remove from group**, once settled up) members.
  Archived ones are under **Former members**, where they can be restored.
- **Personal view** — everything is shown from the signed-in member's side: "you owe / you are owed / you lent / you borrowed".
- **Activity feed** — every change is logged with who made it: under **Group**, the latest ones and **All activity**. Deleted expenses and payments can be **restored** there or under **Deleted items**, exactly as they
  were, except that one from a category removed since goes to General. They're kept indefinitely, so nothing is ever erased by deleting it.
  The feed shows the latest 200 changes; **Deleted items** has everything that can be restored, however old.
- **Insights** — spending by category, by month, and paid-vs-share per person; whole group or just your share. Money back is
  taken off its category and month.
- **Export** — every expense and payment as a CSV file, with a column for each person's share. When several people paid, "Paid by"
  says how much each: `Anna 30.00 + Ben 20.00`. Money back has the type `Income` and positive amounts: "Paid by" is who received it,
  and the shares are what each person gets, so take these rows off when adding up. The description of a payment is what it was for: `For Dinner 25.00 + Taxi 9.50`. If Excel shows it all in one column, it's set to a region that separates with
  semicolons: import the file with **Data → From Text/CSV** instead.
- **Import from Splitwise** — bring in a group's expenses and payments from the spreadsheet Splitwise exports. You see what's in it and say who
  is who before anything is saved, and importing a newer export later only adds what's new. [How it works](#importing-from-splitwise).
- **Settings** — under **Group**: group name, display currency, simplify debts, default split, export and import, your UPI ID, notifications, and signing out, here or on all devices.
- **Phone and computer** — on a phone there are four tabs at the bottom, **Expenses**, **Balances**, **Insights** and **Group**, with the button to add an expense in the middle. On a wide
  screen your groups are on the left, and details and forms open next to the list. Light or dark follows the device.

What the app is for is in [`PRODUCT.md`](PRODUCT.md), and how it looks and why in [`DESIGN.md`](DESIGN.md).

## Access: sign-in, groups and invites

- **Email and password, or Google** (Supabase Auth). Signed-out visitors only see the sign-in screen.
- **Email sign-up sends a 6-digit code.** The account stays unconfirmed until that code is entered.
  Passwords are hashed by Supabase Auth (bcrypt) in `auth.users`; the app never stores the password itself.
- **Forgot password** emails a 6-digit code, then saves a new password the same way.
- **Creating a group.** Sign-up is open to anyone, so an account that isn't active in any group must enter
  `GROUP_PASSCODE` to create one. People already in a group can create more without it.
  If `GROUP_PASSCODE` isn't set, accounts with no group can't create one.
- **Joining a group = its invite link**, `/join/<code>`, with no passcode. After signing in, you either claim an existing
  (not-yet-claimed) person or join as a new one. The link is stored in `members.auth_user_id`, once per group,
  so every later visit is just signing in. The invite is kept through Google sign-in and the email code.
- **The link is the key.** Codes are 128 random bits. Anyone who has one can join, so send it only to the group and
  replace it under **Group** if it gets out.
- **Only a group's active members can see or change its data.** To everyone else the group looks like it doesn't exist. The one exception is what a link for picking items shows.
- **A link for picking shows one bill to whoever has it**: its description, date, items, amounts, tax, tip and discount, the group's name, the names and colors of the people who are
  in the group now, and who picked what. Not who paid or who's on the items, no balances, notes, comments, photos, other expenses or email addresses, and not who has an account.
  All it can change is the picks, for anyone on that list, so they're only suggestions until someone in the group saves them. The first time someone picks, whoever made the link gets a
  notification, if they have those on. At most 30 saves a minute go through one link.
- The secret in that link is 128 random bits after a `#`, `/pick#<secret>`, so it's not in the server's logs, and chat apps that look for a preview only find a general text. A link that ended
  looks the same as one that never existed. Like the invite code it's stored as it is, so that everyone in the group can copy it again. If it gets out, replace it, which keeps the picks, or turn it off.
- **Archiving** a member revokes their access, and they can't come back by invite link until someone restores them.
  **Deleting** one (only possible with no history) leaves no record of them, so replace the link too if they shouldn't return.
  You can't remove yourself.
- The browser talks to Supabase itself for one thing only, [live updates](#live-updates). Google sign-in runs through `/auth/login` → Google → `/auth/callback`.
  Email sign-in, confirmation, and password reset run through `/auth/email/*`.
  Sessions live in cookies (refreshed by `src/proxy.ts`) that scripts of this site can read, and all data goes through
  the route handlers in `src/app/api/`, which use the **service role key**. RLS is on with no policies for the app's tables,
  so the anon key can't read or write any of them, signed in or not.
  <a id="live-updates"></a>
- **Live updates only say that something changed.** The database sends an empty message to the group's private channel in Supabase Realtime, and the page answers by loading the group from the app as
  always. For that the browser gets the project's address, its anon key and the access token of its own sign-in from `/api/live`; never the refresh token or the service role key.
  With these it can listen to groups that account is active in, which the only policy there is checks (on `realtime.messages`), and ask the function behind it, `may_listen`, the same thing. It can't send anything there.
  Supabase looks at that when a page connects and when its token is renewed, within the hour. Until then, a page that someone has open as they're archived or signed out elsewhere can still
  hear _that_ something changed, but no longer load it. Supabase's free plan allows 200 connections at once, one for each open group page, and 2 million Realtime messages a month, and a group
  that's open is loaded more often than without live updates: a few seconds after opening it, and after each change.
- **Photos are only for the group.** They're in a private Storage bucket that has no policies, so only the server gets at them. It checks that
  you're an active member each time it sends one, and tells the browser not to keep it. It only takes real JPEG, PNG and WebP files
  of up to 4 MB, and strips their metadata itself, whatever the browser did.
- **Scanning sends the photo to an AI service**, and the form says so. It only happens when someone taps **Scan**, and only a group's active members can. The server sends the photo, without its
  metadata, and instructions that are always the same to [OpenRouter](https://openrouter.ai), which passes them on to a company that runs the model
  `deepseek/deepseek-v4.1-flash-1214`. Nothing about the group, its people or the account is sent, but whatever is printed on the receipt is in the photo. Each request has
  `zdr: true` and `data_collection: "deny"`, so only companies that say they keep nothing and don't train on it get it, and `require_parameters: true`. If there's none, scanning fails;
  it never tries without these or with another model. What comes back is only used to fill in fields of the form, after a strict check.
- **Looking up an exchange rate sends two currencies and a day** to [Frankfurter](https://frankfurter.dev), and nothing about the group, its people or this app. The server does that,
  not the browser, when someone chooses another currency or changes the day of such an expense. What comes back has to be a rate for exactly that, from at most two weeks before the day.
  At most 100 lookups a day go out for each account and 2,000 for everyone together, counted in the database, and none for days before 2000. Without one, the rate can be typed.
- **Scans are limited** to 30 a day for each account and 200 for everyone together, counted in the database before anything is sent. A day is one in UTC.
  One that's stopped counts too. The form ignores its answer, but on Vercel the server can't tell with the Bun runtime that nobody is waiting any more, so it may still be paid for.
- Every query filters by the group in the URL, and the database itself refuses payers, splits and payments that name
  someone from another group.
- Activity is attributed to the signed-in member on the server; the client can't spoof it.
- **Only you can set, change or remove your UPI ID**, and setting it takes a sign-in that hasn't ended. A page that still shows another account, because someone else signed in in
  another tab, can't change it. Nobody can add one for someone else, not even for a person without an account, because
  that's where the money would go. The server only gives it to active members of a group in Indian rupees that you're active in, and the app only asks for it when they're about to pay you.
  It isn't in exports, activity, notifications, invites or links for picking. Someone who has seen it may of course have written it down.
- **Notifications go through the push service of the browser's maker** (Google, Mozilla, Apple or Microsoft), encrypted so that it can't read them. The
  server only sends to those, because the address comes from the browser. Each belongs to one sign-in and stops when that ends. When someone else signs in
  where an account was left signed in, that account's are turned off there.
- **Signing out**, in the account menu, is about the device you're on. **Sign out on all devices** under **Group → Settings** is for a lost phone: it ends every sign-in of the account and
  all of its notifications, and a new password does the same for the other devices. What a device already has on its screen stays there, and it can
  still load data for up to an hour, until its access token expires.
- Money is stored as integer cents. Split amounts are computed on the server and saved atomically through the
  `save_expense` Postgres function, which also checks that shares add up to the total, and that items do too and belong to the same people.
  For an expense in another currency, it also works out the conversion again and refuses an amount that isn't what the original one comes to at the rate.
- When a bill is split by item, everyone's part is one exact calculation that's rounded to cents once, at the end. Cents left over go to whoever lost most by rounding.

## Paying off specific expenses

A payment can say which expenses it's for, and how much of it goes to each. That's a note about the money: balances, debts and charts are worked out from the whole payment, the same as without it.

- **What someone owes on an expense** is their share, divided between those who paid in proportion to what they paid. If two people owe each other on it, only the difference counts. For
  money back it's the other way round: whoever received it owes the others.
- **In the form**, **What it's for** lists the open expenses between the two people, newest first. The amount is the sum of what's ticked until you type another one. If that's less, the oldest are
  paid first and the last one partly; if it's more, the rest is a payment that isn't for any expense.
- **"Marked as paid"** only means that a payment says so. A group that settles up with plain payments sees nothing about it on its expenses, because they may well be settled:
  that's under **Balances**. **Settle this** is only there for someone who still owes the other person. It isn't if the two are even between themselves, although with
  simplified debts Balances may have one pay the other for someone else. Such an expense can still be ticked in the form.
- **When something changes afterwards**, a payment never covers more than what's owed, or more than it is. If an expense gets smaller or is paid by someone else, what payments cover is lowered, the
  newest payment first, and Activity says so. The same goes for a payment that's lowered without saying what it's for, and for something restored after others took its place. A payment between other people
  starts without any. If someone takes expenses off a payment, Activity names them, or from three on the first one and how many others. What was for a deleted expense, or by a deleted payment, doesn't count until that's restored.

## Expenses in other currencies

A group has one currency. Balances, debts, payments, charts and everything else that adds up are in that one. An expense that was paid in another one keeps what was paid and the exchange
rate, and counts with what that comes to in the group's currency.

- **In the form**, everything you type is in the currency of the receipt: the amount, what each person paid or owes, and the items with tax, tip and discount. Next to it is what
  that is in the group's currency.
- **The rate and the total belong together.** Change one and the other follows. The one you typed stays when the amount changes. If your bank says what it took, type that as the total: the rate is then worked out from it.
- **The rate is looked up** for the day of the expense, at [Frankfurter](https://frankfurter.dev), a free service that combines what central banks publish. The form says which day it's from.
  On weekends and holidays that can be the last one before, and for a day to come it's the latest there is. If you're typing your own by then, it's only offered. It's an average, so what a
  bank or an exchange office takes is usually a little different. If there's no answer, or it takes too long, type the rate. Saving never waits for it.
- **A saved rate never changes by itself.** Opening, editing or restoring the expense keeps it, to the cent. If you change the day, the rate of that day is offered, but only used if you say so.
- **Rounding**: the total is converted exactly and rounded once, half a cent up. Parts are converted from that total, so they always add up to it. Cents left over go to whoever lost most
  by rounding. Yen, won and dong are entered without decimals, and dinars with three.
- **Payments are always in the group's currency**, and so are repeating expenses, because nobody can know the rates to come.
- **The group's currency can't be changed** while it has such an expense, not even a deleted one, because it could be restored. The rates lead to the currency it has now, so they'd be wrong. Without any, changing it
  only changes how amounts are shown, as before: nothing is converted.
- **Scanning** a receipt in another currency says so and offers to change to it. Signs that several currencies have, like `$`, are asked about.
- **The export** has the amounts in the group's currency as always, and `Original currency`, `Original amount` and `Exchange rate` in columns at the end, if there's any such expense.
- **People who pick what they had** see the prices on the bill, and what they'd owe in the group's currency.

## Paying with UPI

This is only there in a group in Indian rupees, for a new payment that you make yourself, to someone who has added their UPI ID.

- **Copy the ID and enter it in your UPI app**, or **scan the QR code** if you have the app open on another screen. These work for any amount your bank allows.
- **On one phone** you can save the QR code and choose the picture in the UPI app. Between people, UPI apps only take up to ₹2,000 that way, so above that it isn't offered.
- **The payment link comes last, because it often doesn't work.** NPCI, which runs UPI, has told apps since April 2024 to refuse payments between people that start from a link
  (its circulars OC-76A and OC-76C). An app may open with everything filled in and then decline. On an iPhone with several UPI apps, the phone decides which one opens. If there's none, nothing happens.
- **Check the name your UPI app shows** before you pay. It comes from the bank, and the one here is only what the group calls that person. If an ID was added or changed in the last 7 days,
  the form says so: someone who got into an account could have put in their own. It also does if an account claimed that person in the last 7 days, because whoever has the invite link can
  choose anyone who hasn't joined yet. Joining as someone new doesn't count. The ID is looked up again when you come back to the form, which says so if it was changed or removed.
- **The app never knows whether you paid**, so it records nothing by itself. What you filled in is kept on the device while you're in the other app, for a day at most, even if the phone drops the page or
  your sign-in ends. It opens again for the same account only. Closing the form, recording a payment to that person or signing out deletes it. If the same payment is recorded meanwhile, by
  the other person for example, the form says so before you record it again.

The amount, name and note in the code are what's in the form. Signs other than letters, digits, dots and hyphens are left out of the name and note, because some apps refuse them.

## Offline use

This is for the installed app: on an iPhone or iPad tap Share, then Add to Home Screen, and in other browsers install it. A browser tab keeps nothing, because that may be on a
computer others use too.

- **Looking things up** — your list of groups and each group you've opened on the device are there as last loaded, with balances, details and insights, and a note says from when. Not kept are
  photos, comments, the items of an expense that's split by item, invite links and UPI IDs. If the server answers with an error, you see that and not an old copy.
- **Adding expenses** — they're listed under **Waiting to be sent**, only on this device, and no balance counts them yet, which Balances and Insights say. Until they're sent you can change or discard them. Exchange rates can
  be typed but not looked up. Photos, scans and repeating expenses need a connection, and so does every other change.
- **Sending them** — happens by itself when the app is open and there's a connection, not in the background. Each expense has an id from the device, so it's saved once even if an answer
  got lost and it's sent again. That goes for adding with a connection too.
- **If one can't be saved** — because someone on it left, its category is gone or the group's currency changed, it stays and says why, and you can correct or discard it. The others are sent anyway.
- **Changing what someone else changed** — what's open follows the latest data. If someone changed an expense, a payment or a repeating expense after you opened its form, saving says what it is
  now and keeps what you typed. Saving again replaces it. That goes for all of the app, not only after being offline.
- **Signing out** deletes all copies from the device and the expenses you still have waiting, also without a connection, and asks first if there are any. Without a connection the session itself
  can't be ended on the server: this browser forgets it, and the app says so. If a session ends some other way, the copies are deleted as soon as the app notices, and expenses that wait stay hidden
  until the same account signs in again. If someone else uses the device in the meantime, signing out keeps those: they can't see them. The sign-in screen says how many there are and can delete them.
- **Being removed from a group** deletes the copy of it the next time the app has a connection. Nobody can take it back from a device that stays offline.

The copies aren't encrypted beyond what the device does itself, so someone who can unlock it and knows how can read them.

**The system can delete it.** Browsers may clear what a site keeps when space gets tight. The app asks them not to once something is waiting, but they decide. Safari deletes the
data of websites that weren't used for 7 days. An app on the home screen [is exempt from that](https://webkit.org/tracking-prevention/), but removing it from the home screen can delete everything, and it has its own storage,
apart from Safari's. So don't leave expenses waiting for weeks. If something can't be kept, or the device doesn't say whether it was, the app says so instead of closing the form.

## Importing from Splitwise

On Splitwise's website, open the group and choose **Export as spreadsheet**. Then choose that file here under **Group → Settings → Import from Splitwise**.

**What's in the file.** Splitwise doesn't document it. This is based on exports people have published and on open-source projects that read them: the columns
`Date, Description, Category, Cost, Currency` in the language of the account, then one for each person, and a "Total balance" row for each
currency at the end. A person's column says what the row changed for them: what they paid minus their share. A payment is a row in the category
Payment. Files saved again by Excel, with semicolons, decimal commas or other dates, work too. There can be up to 5,000 rows, 50 people and 2 MB.

**What you get**

- Everyone's balance changes by exactly what the file says, to the cent.
- The file doesn't say who paid what, only the difference. If one person gets money back, they paid all of it. If several do, they're taken to
  have shared equally what the others don't owe, and each to have paid their own part and what they get back. That's what happened if the
  expense was split equally. The preview marks these rows.
- Nothing is guessed or adjusted. A date like `4/7/2026` or an amount like `1.234` that could mean two things, and rows that don't add up, are listed as problems and left out.
  A date only counts as clear if others in the file show whether the day or the month comes first.
- Rows in another currency than the group's are left out, because the file has no exchange rates: add those yourself. So are the ones where nobody owes anything, because the file doesn't say who paid them.
- Categories go to the group's one with the same name or the obvious one, such as Dining out to Food & drink, otherwise to General. Splitwise's own names are only known
  in English. Comments, notes and photos aren't in the file.

**Importing again.** Each row is remembered by its date, description, cost and what it changed for each name in the file. So the same row is never imported
twice, even if you match people differently or deleted the expense here in the meantime, and two rows that are exactly alike both count. The description
of a payment doesn't count, because it's in the language of the account.

If the account's language was changed to one whose word for payments isn't [known here](src/lib/splitwise.ts), payments imported before come back as
new expenses with the same effect. The preview points them out as rows that may be in the group already: leave them out.

If something is changed on Splitwise after an import, or someone is renamed there, it's a new row. The preview says how many of the rows imported before
are no longer in the file, and points out new ones that look like something the group already has: the same amount and people, or the same date, amount and
description. You can leave those out. If you import a changed one, delete the old one here.

## Setup

1. **Create a Supabase project**, open the SQL editor, and run [`supabase/schema.sql`](supabase/schema.sql).
   (Already have an older version running? See [Upgrading](#upgrading) instead.)
   This also creates the private bucket `receipts` for photos; don't make it public or add policies to it. A free Supabase project
   has 1 GB of file storage. Photos are at most about 1.5 MB, so that's enough for around 700 of them, and usually many more.
2. **Create Google OAuth credentials** — Google Cloud Console → APIs & Services → Credentials →
   _Create OAuth client ID_ (type: Web application). Add this **Authorized redirect URI**:
   `https://<your-project-ref>.supabase.co/auth/v1/callback`
3. **Enable Google in Supabase** — Authentication → Sign In / Providers → Google: paste the client ID and secret.
   Email is already enabled. Leave **Confirm email** on.
4. **Send confirmation codes, not only links** — Authentication → Emails. Replace **Confirm signup** with
   [`supabase/templates/confirmation.html`](supabase/templates/confirmation.html) and **Reset password** with
   [`supabase/templates/recovery.html`](supabase/templates/recovery.html). Both templates include `{{ .Token }}`,
   the 6-digit code the app asks for. The built-in mailer is rate-limited; add custom SMTP on that same page
   before the group relies on it.
5. **Close the public channels** — Realtime → Settings: turn **Allow public access** off. The app only uses private ones for its [live updates](#live-updates), so nobody needs the others.
   Leave Realtime itself on.
6. **Allow your app's callback** — Authentication → URL Configuration: set _Site URL_ to your production URL and add
   `http://localhost:3000/auth/callback` and `https://<your-app>.vercel.app/auth/callback` to _Redirect URLs_.
7. **Configure env vars**: copy `.env.example` to `.env.local` and fill in the first four values. `CRON_SECRET` is only for the deployed app, and the `VAPID_` ones are for
   [notifications](#notifications), which work in the built app (`bun run build`, then `bun run start`) but not with `bun run dev`.
8. **Run locally**:

   ```bash
   bun install
   bun run dev
   ```

   Open http://localhost:3000, create an account (or continue with Google), and create a group with the passcode. Then add
   the others under **Balances** (they can claim their entry when they join) and send them the invite link from **Group**.

Bun is the package manager, type checker (`bun run typecheck`), test runner (`bun test`) and the runtime for Next.js. Use the
version in `package.json` or newer; 1.3 can't read `bun.lock` and has no type checker.

Biome lints and formats: `bun run lint` checks the code, formatting and import order without changing anything, `bun run lint:fix`
also applies the safe fixes, and `bun run format` only formats. The rules and the reasons for the exceptions are in `biome.jsonc`.

To try the app without a Supabase project, use the local one below.

## Local database and tests

You need [Docker](https://docs.docker.com/get-docker/) running, and Node 22 or newer for Playwright. Nothing here uses `.env.local`: the
address and keys come from the local Supabase stack each time, and every command refuses to run if that address isn't on this computer.

```bash
bun install
bun run db:start     # Postgres, Auth, Storage, Realtime and a test mailbox in Docker, with the migrations applied
bun run db:seed      # demo users and groups; safe to run again
bun run dev:local    # the app on http://localhost:3000, using the local database
```

| Sign in as          | Password            | In                               |
| ------------------- | ------------------- | -------------------------------- |
| `anna@example.com`  | `splitwisely-local` | Flat 12 (EUR) and Goa trip (INR) |
| `ben@example.com`   | `splitwisely-local` | Flat 12                          |
| `carla@example.com` | `splitwisely-local` | Goa trip                         |

Carla has a made-up UPI ID, to see how Anna would pay her in Goa trip. These accounts exist only on your computer. The passcode for creating a first group is `letmein`. Emails, such as sign-up codes, show up
at http://127.0.0.1:54324. `bun run db:reset` deletes everything local, stored photos included, and seeds it again; `bun run db:stop` stops Docker and keeps the data.

If your local stack is from before there were live updates, run `bun run db:stop` and `bun run db:start` once, which starts Realtime and keeps the data, and then `bun run db:reset` for the new migration.

**Tests**

```bash
bun test                                          # unit tests, no Docker needed
bunx playwright install chromium --no-shell       # once, for the browser tests
bun run test:e2e                                  # builds the app, then runs both suites below on it
bun run test:api                                  # API and database rules, with bun test
bun run test:browser                              # Chromium, mostly phone-sized, with Playwright
```

The e2e tests need `db:start`, but not the seed: each one makes its own users and groups and leaves your data alone. What they
make stays in the local database until `db:reset`. One of them upgrades a filled database from the single-group version with every migration
there is, and compares it with a new install; it works in databases of its own and deletes them. They run the app on port 3100, and once more without a key for scanning on 3103.
Stand-ins answer instead of the services for scanning, notifications and exchange rates, so no test reaches a real one. Realtime is the real one, in the local stack. To run a few of them:
`bun run test:browser settings` (by file) or `bun run test:api -t invite` (by name). Reports, traces and the app's log are in `e2e/.output`,
with the logs and traces of the last five runs that failed. The log also says which pages were asked for, and how that was answered.

Check these by hand, because nothing automated covers them: looking up a rate at the real service, signing in with Google (needs a real Google project), live updates on the hosted project (open a group on two devices), installing the app on a
phone, paying with real UPI apps (the link, scanning the code, and choosing a saved picture), sharing a link for picking with the phone's own list of apps and what a chat app shows of it, taking a photo with a phone's camera, HEIC photos, Safari, and the deployed site with its daily call. Scanning is tested with a stand-in for OpenRouter, so how well real
receipts are read isn't: use `bun run try-scan`. Notifications are tested with a stand-in for the push services, so also check on a real
phone, on Android and on an iPhone from the installed app:

- Turn them on, have someone else add an expense with you, and tap the notification while the app is closed and while it's open: it opens that expense.
- **Hide details**, and what the lock screen shows then.
- Tap one while you're halfway through adding an expense: it asks before leaving that.
- Sign out: the next change doesn't arrive. **Sign out on all devices** on a computer: it doesn't arrive on the phone either.
- An app that was installed before this version still opens, also without a connection, and can turn them on.

## Deploy to Vercel

[`vercel.json`](vercel.json) runs the app on Bun and installs packages exactly as `bun.lock` says.

1. Push this folder to a Git repo and import it in Vercel (framework preset: Next.js — no extra config needed).
2. Add `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `GROUP_PASSCODE` and `CRON_SECRET` (make one up with
   `openssl rand -hex 32`) under **Project → Settings → Environment Variables**. After changing one, deploy again.
3. Deploy, make sure the Vercel URL's `/auth/callback` is in Supabase's Redirect URLs (step 6 above), then create
   your group and share its invite link.

<a id="notifications"></a>
**Notifications** are off until you add three more variables: run `bunx web-push generate-vapid-keys` once, put the two keys in `VAPID_PUBLIC_KEY` and
`VAPID_PRIVATE_KEY`, and set `VAPID_SUBJECT` to `mailto:` and an address where you can be reached, or your site's `https:` address. Push services see that one, and
Apple's refuses made-up ones. Keep the keys: with new ones, everyone has to turn notifications on again. Never put the private key in Git.

<a id="scanning-receipts"></a>
**Scanning receipts** is off until you add `OPENROUTER_API_KEY`, a key from [openrouter.ai](https://openrouter.ai/settings/keys). Each photo costs money, from the credit of that account:

- Give the key a credit limit. One request can't cost more than a few cents, because the length of the answer is capped, and there are at most 200 a day.
- In OpenRouter's privacy settings, allow **ZDR only**. Without that, its `zdr` setting also lets through companies that keep something for a while if it looks like abuse.
  Leave the logging of inputs and outputs off. OpenRouter itself checks photos for abuse of children, and may keep what it finds.
- Try it with your own receipts: put the key in `.env.local` and run `bun run try-scan --currency EUR receipt.jpg`. It prints what's read, how long it took and what it cost.
  `--effort low` lets the model think a little first. The app uses `none`, which hasn't been compared on real receipts yet.

**About the daily call.** Repeating expenses are created when someone opens the group or the list of groups. For groups nobody opens,
Vercel calls `/api/cron/daily` once a day, between 5 and 6 in the morning UTC, with `CRON_SECRET` to show that it's Vercel. Without that
variable every call is refused, and the only difference is that those groups wait until someone opens them. It's a Cron Job in `vercel.json`, which the
free plan includes and which only runs in production. Vercel is replacing those with Schedules, still in beta when this was written and
also active in preview deployments. The route works with either. **Project → Settings → Cron Jobs** shows the job and lets you run it.

**About the Bun runtime.** On Vercel it's in beta, and has no automatic source maps (server errors point at built code) or bytecode caching
(cold starts can be slower). To go back to Node, remove `bunVersion` and `buildCommand` from `vercel.json`, and `--bun` from the scripts in `package.json`.
Don't set `engines.node` in `package.json` or `runtime` in `src/proxy.ts`: Vercel's Bun runtime doesn't allow either.

`bunVersion` only covers the running app. Vercel's build image has Bun 1.4 now and picks it from `bun.lock`, so `installCommand` and `buildCommand`
don't name a version. Older Bun versions can't read `bun.lock` and don't fully support Next.js's Cache Components, so don't pin one there.

## Upgrading

### From a version with multiple groups

Take a backup (step 3 below), run the migrations you haven't run yet in the SQL editor, one file at a time and in this order, and
then deploy the new version straight away: it needs them, and from 007 on the version you have running can't show or save anything.

1. [`005_custom_categories.sql`](supabase/migrations/005_custom_categories.sql) — categories per group. Every group gets the 11 there
   were. An expense with any other category, which the app has always shown as General, is moved to General.
2. [`006_default_split.sql`](supabase/migrations/006_default_split.sql) — a default split per group.
3. [`007_multiple_payers.sql`](supabase/migrations/007_multiple_payers.sql) — several people can pay one expense. Balances stay the same.
4. [`008_income.sql`](supabase/migrations/008_income.sql) — money back.
5. [`009_restore_deleted.sql`](supabase/migrations/009_restore_deleted.sql) — restoring deleted expenses and payments. What was
   deleted before this can't be restored.
6. [`010_comments.sql`](supabase/migrations/010_comments.sql) — comments on expenses.
7. [`011_receipt_photos.sql`](supabase/migrations/011_receipt_photos.sql) — photos of receipts, and the private bucket `receipts` for them.
   If you already have a bucket with that name, this fails without changing anything.
8. [`012_recurring_expenses.sql`](supabase/migrations/012_recurring_expenses.sql) — repeating expenses. Add `CRON_SECRET` in Vercel before you
   deploy, see [Deploy to Vercel](#deploy-to-vercel).
9. [`013_splitwise_import.sql`](supabase/migrations/013_splitwise_import.sql) — importing from Splitwise.
10. [`014_push_notifications.sql`](supabase/migrations/014_push_notifications.sql) — notifications and reminders. They stay off until you add the
    `VAPID_` variables, see [Notifications](#notifications).
11. [`015_itemized_splits.sql`](supabase/migrations/015_itemized_splits.sql) — splitting a bill by item. The version before this keeps working on it, but can't
    edit an expense that's split by item, so reload the app where it's still open.
12. [`016_pick_links.sql`](supabase/migrations/016_pick_links.sql) — links for picking items. The version before this keeps working on it.
13. [`017_receipt_scans.sql`](supabase/migrations/017_receipt_scans.sql) — the limits for scanning receipts. The version before this keeps working on it. Scanning stays off
    until you add `OPENROUTER_API_KEY`, see [Scanning receipts](#scanning-receipts).
14. [`018_payment_parts.sql`](supabase/migrations/018_payment_parts.sql) — what payments are for. The version before this keeps working on it.
15. [`019_upi_ids.sql`](supabase/migrations/019_upi_ids.sql) — UPI IDs, and when an account claimed someone. The version before this keeps working on it.

16. [`020_other_currencies.sql`](supabase/migrations/020_other_currencies.sql) — expenses in other currencies. No amount changes. The version before this keeps working on it, but doesn't
    know about them: if it saves such an expense, the amount in the group's currency stays, and the original one and the rate are gone.
17. [`021_sent_once.sql`](supabase/migrations/021_sent_once.sql) — saving an expense only once however often it's sent, for [offline use](#offline-use), and not replacing what someone else
    changed without saying so. The version before this keeps working on it. If you go back to that one, it ignores the ids: an expense that's sent again then, from an app that's still the newer one,
    is there twice.
    Run it before you deploy: without it groups can't be opened.
18. [`022_live_updates.sql`](supabase/migrations/022_live_updates.sql) — telling open pages that a group changed. Nothing in your tables changes. Run it before or after you deploy: the version before
    this ignores it, and without it this one works as before, only not live. Then turn off **Allow public access** under Realtime → Settings.

**Before you deploy**, check in the SQL editor of the hosted project that notifications can tell who's still signed in:

```sql
select has_table_privilege('postgres', 'auth.sessions', 'SELECT');
select rolbypassrls from pg_roles where rolname = 'postgres';
```

Both have to be `true`, as they are on the local stack. If one isn't, 014 still runs, but its function `is_live_session` can't see any sign-ins. Then notifications can't be
turned on or sent, so leave out the `VAPID_` variables, nobody can save a UPI ID (removing one works), nothing is live, and **Sign out on all devices** only signs out the device it's used on, and says so. Everything else works.

A backup of the database, as in step 3 below, doesn't have the photos themselves in it.

### From the single-group version

**Before you start:**

1. **Check that the new version builds**: `bun install --frozen-lockfile && bun run build` must finish without an
   error. If it stops with a security warning about Next.js, sort that out first. Once 004 is applied the old version is no
   use, so you need a new one ready to deploy.
2. **Check that it builds on Vercel too**: push the branch and open the build log of its preview deployment. It should show
   `bun install` 1.4 or newer and finish without errors. In **Project → Settings → Build and Deployment**, check that no Install Command
   override is saved.
3. **Take a backup.** Free Supabase projects have no downloadable backups, so make one yourself. This needs Docker.
   Copy the **Session pooler** connection string from **Connect** in the Supabase dashboard; the direct one often works only
   over IPv6. Put your database password in it, with special characters percent-encoded (`@` is `%40`, `#` is `%23`, `/` is `%2F`):

   ```bash
   bunx supabase db dump --remote="<connection string>" -f backup-schema.sql
   bunx supabase db dump --remote="<connection string>" --data-only --schema public -f backup-data.sql
   ```

   Check that `backup-data.sql` has your expenses in it, and keep both files out of Git. Sign-in accounts live in
   Supabase Auth, which 004 doesn't touch, so they aren't included.
4. **Check the members table** in the SQL editor:

   ```sql
   select conname from pg_constraint where conrelid = 'members'::regclass and contype = 'u';
   ```

   Before 004 this should return only `members_auth_user_id_key`. Nothing at all means 002 is missing. If there is anything
   else, stop and look into it: an extra unique rule could stop someone from being in more than one group.

Run the migrations you haven't run yet in the SQL editor, one file at a time and in this order:

1. [`002_google_auth.sql`](supabase/migrations/002_google_auth.sql) — only if you installed before Google sign-in. Safe to run again.
2. [`003_save_expense_activity.sql`](supabase/migrations/003_save_expense_activity.sql) — if you haven't yet. The single-group
   version needs it to save expenses. Never run it after 004.
3. [`004_multi_group.sql`](supabase/migrations/004_multi_group.sql) — multiple groups.
4. The ones [listed above](#from-a-version-with-multiple-groups), from 005 on.

**Run them first, then deploy the new version straight away.** The two don't mix:

- Once 004 is applied, the old version can't add expenses, payments or people, or edit expenses. Settings changed there are
  lost. It also ignores group boundaries, so don't keep it running next to the new one or roll back to it.
- The new version doesn't work at all until 004 is applied.

**After deploying, delete the old deployments** in Vercel (**Project → Deployments**). Each one keeps running at its own URL with
the service role key it was built with, and its code shows every group's data to anyone who is a member of any group.

004 moves everything you have into one group named after your old settings. People, balances and history don't change, and
everyone who had joined still has access. It runs in one transaction, so if it fails nothing has changed. The old
`settings` table is kept but no longer used.

The passcode no longer lets people join: send them the invite link from **Group**. If nobody had joined yet, no one can
open that screen, so read the code with `select name, invite_code from groups;` in the SQL editor and open `/join/<code>`.

## Project layout

```
supabase/schema.sql          tables, RLS and functions for new installs
supabase/migrations/         the same, step by step, for existing installs
src/lib/splits.ts            split maths (largest-remainder rounding)
src/lib/bill.ts              what everyone owes of a bill that's split by item
src/lib/leave.ts             leaving the page without being asked twice about what isn't saved
src/lib/text.ts              cleans up what people type before it's saved
src/lib/default-split.ts     how new expenses start out
src/lib/balances.ts          net balances, pairwise debts, simplify debts, totals per currency
src/lib/payback.ts           what payments are for, and what's still open on an expense
src/lib/upi.ts               what a UPI ID looks like, and the payment link
src/lib/qr.ts                QR codes, made in the browser with the package `uqr`
src/lib/payment-draft.ts     keeps a payment that's being made in another app
src/lib/names.ts             lists of names
src/lib/insights.ts          what the charts show
src/lib/money.ts             parsing and formatting amounts
src/lib/currency.ts          currencies an expense can be paid in, and converting with an exchange rate
src/lib/calculator.ts        sums typed into amount fields
src/lib/csv.ts               the exported spreadsheet
src/lib/schedules.ts         how often expenses can repeat (when exactly is up to `occurrence_date` in the database)
src/lib/splitwise.ts         reads Splitwise's spreadsheet
src/lib/browser-push.ts      turns notifications on and off in the browser
src/lib/scale-photo.ts       makes photos smaller in the browser
src/lib/image-file.ts        checks photos on the server and strips their metadata
src/lib/*.test.ts            unit tests (bun test)
scripts/                     local database: start, reset, seed, and the check that keeps them off hosted projects; `try-scan.ts` reads a receipt with the real service
e2e/                         API, database and browser tests, and the script that runs them
src/proxy.ts                 refreshes the Supabase Auth session cookie on API requests
src/app/auth/                email sign-in, confirmation, password reset, Google sign-in, sign-out
src/lib/server/              Supabase clients, group access checks, invites, validation, data loading
src/app/page.tsx             my groups
src/app/groups/[groupId]/    one group
src/app/join/[code]/         invite links
src/app/pick/                links for picking items, without an account
src/app/api/groups/          list and create groups
src/app/api/groups/[groupId] state, expenses (with their items, link for picking, comments and photos), schedules, payments, members, categories, activity, settings, invite, export, import, exchange rates, notifications, reminders (active members only)
src/app/api/cron/daily/      the daily call from Vercel
src/app/api/push/            notifications in one browser
src/app/api/join/            open an invite, then join
src/app/api/picks/           open a link for picking, then save what someone had (no account needed)
public/sw.js                 service worker: the page that's shown offline, and showing notifications
src/app/api/live/            what a browser needs to listen to changes
src/lib/live.ts              listens to whether a group changes; `live-reload.ts` next to it decides when to load it again
src/lib/kept.ts              what's on the device for offline use; `send-waiting.ts` next to it sends the expenses that wait
src/components/              client UI: group list, join and sign-in screens, store (context), dialogs, expense form, tabs
```
