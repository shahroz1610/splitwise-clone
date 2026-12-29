---
name: Splitwisely
description: Shared expenses, where each person sees at once where they stand.
colors:
  accent: "#0a2d67"
  accent-fg: "#ffffff"
  accent-hover: "#0d3a85"
  link: "#1a62bb"
  owed: "#11722f"
  owe: "#b3261e"
  alert: "#7a4a00"
  alert-soft: "#fff1d2"
  bg: "#f0f1f5"
  surface: "#ffffff"
  subtle: "#e6e8ef"
  bar: "#ffffff"
  rule: "#f0f1f5"
  border: "#dddfe9"
  field: "#7f86a3"
  pressed: "#ffffff"
  pressed-line: "#767d9b"
  fg: "#20294c"
  muted: "#5c6080"
  backdrop: "rgb(32 41 76 / 0.5)"
  accent-dark: "#459af8"
  accent-fg-dark: "#041720"
  accent-hover-dark: "#6bb0fa"
  link-dark: "#7db8fb"
  owed-dark: "#4cd471"
  owe-dark: "#ff8f89"
  alert-dark: "#f5c264"
  alert-soft-dark: "#2e2612"
  bg-dark: "#041720"
  surface-dark: "#091e2c"
  subtle-dark: "#12293a"
  bar-dark: "#022332"
  rule-dark: "#1b3041"
  border-dark: "#2b3950"
  field-dark: "#5f7189"
  pressed-dark: "#31506a"
  pressed-line-dark: "#7d92aa"
  fg-dark: "#f0f1f5"
  muted-dark: "#9aa6b6"
  backdrop-dark: "rgb(1 9 14 / 0.7)"
typography:
  lead:
    fontFamily: "Figtree, ui-sans-serif, system-ui, sans-serif"
    fontSize: "2.5rem"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "-0.03em"
    fontFeature: "tnum"
  lead-desktop:
    fontFamily: "Figtree, ui-sans-serif, system-ui, sans-serif"
    fontSize: "2.75rem"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "-0.03em"
    fontFeature: "tnum"
  title:
    fontFamily: "Figtree, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.03em"
  title-desktop:
    fontFamily: "Figtree, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.625rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.03em"
  amount:
    fontFamily: "Figtree, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: 1.375
    fontFeature: "tnum"
  section:
    fontFamily: "Figtree, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Figtree, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.45
  button:
    fontFamily: "Figtree, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.2
  label:
    fontFamily: "Figtree, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
  small:
    fontFamily: "Figtree, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.4
  micro:
    fontFamily: "Figtree, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1
rounded:
  segment: "0.5625rem"
  control: "0.625rem"
  tray: "0.75rem"
  card: "0.875rem"
  sheet: "1.25rem"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  2xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-fg}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    padding: "4px 16px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
  button-primary-lg:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-fg}"
    rounded: "{rounded.tray}"
    padding: "4px 20px"
    height: "52px"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    padding: "4px 16px"
    height: "44px"
  button-ghost:
    textColor: "{colors.fg}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    padding: "4px 16px"
    height: "44px"
  button-ghost-hover:
    backgroundColor: "{colors.subtle}"
  icon-button:
    textColor: "{colors.muted}"
    rounded: "{rounded.control}"
    size: "44px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "48px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
  segments:
    backgroundColor: "{colors.subtle}"
    rounded: "{rounded.tray}"
    padding: "4px"
  segment-pressed:
    backgroundColor: "{colors.pressed}"
    textColor: "{colors.fg}"
    rounded: "{rounded.segment}"
    padding: "1px 12px"
    height: "36px"
  segment-current:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-fg}"
    rounded: "{rounded.segment}"
    padding: "1px 12px"
    height: "36px"
  row:
    textColor: "{colors.fg}"
    padding: "10px 16px"
    height: "56px"
  notice:
    backgroundColor: "{colors.subtle}"
    rounded: "{rounded.control}"
    padding: "10px 12px"
  notice-alert:
    backgroundColor: "{colors.alert-soft}"
    textColor: "{colors.alert}"
    rounded: "{rounded.control}"
    padding: "10px 12px"
---

# Design System: Splitwisely

## Overview

**Creative North Star: "One Sentence, One Amount"**

Where someone stands is said in one sentence and one big amount, and what happened starts right below it. The rest of the interface keeps quiet so that number can be read and believed: a pale paper ground, navy ink, white cards, and one typeface. The look of fold.money inspired the colours, type and cards; none of its name, logo, pictures or copy is used.

Colour is information here. Green and red say which way money goes for the person looking, amber says something is wrong or uncertain, and solid navy marks where they are and the main thing to do. In the dark the ground becomes a deep blue-green and the accent a bright blue; each colour keeps its meaning.

It's a tool that is used in short visits, often on a phone. Lists are compact but easy to tap, common actions stay in reach, and motion only shows where a sheet came from. There are no illustrations, mascots or jokes; pictures are what people add themselves, such as receipts and profile photos.

**Key Characteristics:**
- The largest thing on a screen that has a balance is that balance, with a small raised currency sign.
- White cards on tinted paper, split inside by a 2px line in the colour of the paper.
- Colour with a fixed meaning, always next to words that say the same.
- One column with a bar at the bottom on phones; groups, page and details side by side on a computer.
- Light and dark are both complete, chosen by the system setting.

## Colors

Navy ink on cool paper, with green, red and amber kept for what they mean. The tokens ending in `-dark` are the values the same names take under `prefers-color-scheme: dark`; code uses one semantic name for both.

### Primary
- **Ledger Navy** (`accent`; a bright blue in the dark): the current place in the section tabs and the main action. Also marks a control as on (ticks, switches), the focus ring, the plain bars of a chart, and the app's own "S" tile. Its text colour is `accent-fg`, which is white in light and nearly black in dark.
- **Link Blue** (`link`): text that goes somewhere, and small inline actions such as "New group" or "Change". Links within text are underlined as well.

### Secondary
- **Coming-to-You Green** (`owed`): an amount that the person looking is owed or lent.
- **Yours-to-Pay Red** (`owe`): an amount that the person looking owes or borrowed.

### Tertiary
- **Uncertain Amber** (`alert` on `alert-soft`): errors, warnings, amounts that can't be read, splits that don't add up, and changes by someone else. It comes with words, and in a notice with an icon.

### Neutral
- **Paper** (`bg`): the page, the browser's theme colour, and in light the line that splits a card.
- **Card** (`surface`): cards, sheets, fields and outlined buttons.
- **Tray** (`subtle`): trays inside a card, segmented controls, skeletons, and the hover of rows at 60%.
- **Bar** (`bar`): the bar at the bottom of a phone.
- **Rule** (`rule`): the 2px line between parts of a card.
- **Hairline** (`border`): the edge of bars, menus and, in the dark, of cards.
- **Field Line** (`field`): outlines of inputs, secondary buttons and unticked boxes.
- **Key** (`pressed` with `pressed-line`): the chosen key on a tray.
- **Navy Ink** (`fg`): text, and amounts that are not the viewer's own debt. **Slate** (`muted`) is for details, hints, placeholders and icons.
- **Backdrop** (`backdrop`): behind a sheet or a centred dialog.

Categories and people have colours of their own, chosen from a fixed list. They only ever tint an icon tile (18% in the surface, with the icon at 60% in the ink) or an avatar (30% in the surface, initials in the ink), so they don't read as money.

### Named Rules
**The Your-Money Rule.** Green and red are only for money of the person looking. A debt between two others, a payment in a list, a success and a deletion are plain ink.

**The Amber Rule.** What's wrong or uncertain is amber, never red. Red would say that money is owed.

**The Solid Accent Rule.** As a filled area behind text, the accent is only the current section and the main action. Anything else that's chosen is a raised key, a card or an outline. Each page, dialog or inline form has one main action.

## Typography

**Display Font:** Figtree (with ui-sans-serif, system-ui, sans-serif)
**Body Font:** Figtree (the same stack)

**Character:** One friendly geometric sans, tight and heavy in headings, plain in text. Hierarchy comes from size and weight, and digits line up. The latin-ext subset is loaded too, because it has currency signs such as ₹.

### Hierarchy
- **Lead** (600, 2.5rem on phones and 2.75rem from `lg`, 1, -0.03em): the amount that matters most on a page or in a dialog. Over 13 characters it shrinks in proportion, so it stays on one line.
- **Title** (700, 1.375rem on phones and 1.625rem from `lg`, 1.2, -0.03em): the name of the page.
- **Amount** (600, 1.125rem, snug): an amount in a row or a card.
- **Section** (700, 1.0625rem, 1.3, -0.02em, sentence case): headings of cards and dialogs.
- **Body** (400, 0.9375rem, 1.45): text; the title of a row is the same size at 600. Fields are 1rem on phones, because an iPhone zooms in on anything smaller.
- **Label** (600, 0.875rem): above a field, on segments and on small buttons.
- **Small** (0.8125rem, 1.4): details below a title, hints, and the totals of a month.
- **Micro** (0.75rem): labels in the bottom bar, months in date badges, axes of charts. The smallest size there is.

### Named Rules
**The Raised Sign Rule.** From 18px up, an amount has its currency sign at 0.6 of the size and weight 500, raised to the top of the digits, and a minus sign at 65% opacity. In sentences and anything smaller it's written plainly. The text is the same either way, so it's read and copied the same.

**The Tabular Rule.** Amounts have tabular digits and never wrap.

**The Three Capitals Rule.** Uppercase, with 0.04em of spacing, is only for month headings in the list of expenses, the section tabs on a computer, and the large submit button. Everything else is in sentence case.

**The Straight Apostrophe Rule.** Copy has straight apostrophes ("You're settled up"), curly double quotes around names that people typed (“Pizza night”), and a real ellipsis (…). It's short and plain, without jokes.

## Layout

There's one breakpoint for the shell: `lg` (64rem). What's inside a page or a dialog follows the width of its own container, because the same content is in a phone, a middle column and a narrow side panel.

**Below `lg`** it's one column of at most 40rem, with 16px at the sides. In a group, the header stays at the top and a bar with five equal places stays at the bottom: Expenses, Balances, Add, Insights, Group. The bar is 4rem high, plus the safe area. Add is a solid accent square of 52px in the middle; the current place has the accent colour, bolder text and a thicker icon. The list of groups has one large "New group" button at the bottom instead.

**From `lg`** the shell is at most 105rem wide and centred: groups at the left (15.5rem), the page in the middle, and details at the right (`clamp(23rem, 29vw, 28rem)`). The right column has the balance and who owes whom, next to the expenses. An open expense or form takes its place. Without either, the page takes the room. Side columns stick to the window. The section tabs are at the top of the page, with "Settle up" and "Add expense" next to its title.

**Container queries** handle the rest. In the expenses, filters fold up behind a button below 42rem and category tiles go below 20rem; Balances gets a second column at 56rem, Insights at 48rem, and Group a list of its views at 42rem.

Spacing has a 4px base: 8 and 12px within a group of things, 16px around a phone page and in rows, 20px in cards and dialogs, 24px between parts and around the page on a computer. Everything at the edge of the screen respects the safe areas. The smallest supported width is 320px, without scrolling sideways.

## Elevation & Depth

Depth comes from tone first: white on tinted paper. In light, soft navy shadows support it. In the dark there are no shadows; cards and panels have a 1px `border` line instead, so a new raised surface needs both. Nothing uses gradients, blur or glass.

### Shadow Vocabulary
- **Card** (`box-shadow: 0 4px 11px rgb(32 41 76 / 0.07), 0 1px 3px rgb(32 41 76 / 0.12)`): cards, the side panel, and the chosen group in the sidebar.
- **Control** (`box-shadow: 0 1px 4px rgb(32 41 76 / 0.1)`): the chosen key on a tray.
- **Floating** (`box-shadow: 0 9px 25px rgb(32 41 76 / 0.12)`): menus, centred dialogs, short confirmations and the tooltip of a chart.

### Named Rules
**The Line-in-the-Dark Rule.** What has a shadow in light has a line in the dark. Neither appears in the other.

## Shapes

Corners are gently round and grow with the size of the thing: segments (9px), controls and notices (10px), trays and the large button (12px), cards (14px), and the top of a phone sheet (20px). Only avatars, switches, and small round buttons and marks (as on photos and people) are fully round.

Lines have two jobs. A 1px line in `field` outlines what can be filled in or pressed. A 2px line in `rule` splits a card, from edge to edge, so in light the paper seems to show through; in the dark it's a bit lighter than the card.

Icons are Lucide outlines with a stroke of 1.75, and 2.25 when current or ticked. The stroke of a very small tick is thicker. They're 18px next to text and 22px in the bottom bar.

### Named Rules
**The Split Card Rule.** Parts of a card are split by the 2px rule or set in a tray. A card never has another card in it.

## Components

Transitions of colour take 150ms with `cubic-bezier(0.4, 0, 0.2, 1)`. A sheet slides up in 200ms with the same easing, skeletons pulse over 2s, and charts don't animate. With reduced motion there are no transitions, and animations end at once. Every control shows a 2px accent outline with an offset of 2px on keyboard focus; inside clipped rows it's drawn inwards. Hover only applies where there's a pointer that can hover.

Touch targets are at least 44px on phones. Where a control is drawn smaller (small buttons 40px, segments 36px, switches 24px), an invisible area around it makes up for that. From `lg` buttons and icon buttons are 40px, small buttons 32px and segments 32px high.

### Buttons
Plain, solid and easy to hit.
- **Shape:** gently rounded (10px); 44px high on phones and 40px from `lg`.
- **Primary:** solid accent, for the main action. The large one (52px, 12px corners, uppercase) submits a page of its own, such as signing in.
- **Secondary:** surface with a 1px `field` line. This is the default.
- **Ghost:** only text, with a tray on hover; in `link` for small actions next to content.
- **Icon button:** 44px square on phones and 40px from `lg`, muted, with a name for screen readers.
- **Disabled:** half opaque.
- **Deleting:** starts with a secondary button that has a trash icon. It asks in place, with "Keep" and a primary button to confirm. It has no colour of its own.

### Chips
- **Segments:** a few choices on a tray, all visible. The chosen one is a raised key: `pressed`, a `pressed-line` outline and in light the control shadow. When the segments are places rather than choices, the current one is solid accent.
- **Choosing a person or item:** outlined in `field`; when chosen, a tray with a 2px accent outline, often with a tick.

### Cards / Containers
- **Corner Style:** 14px.
- **Background:** `surface`, on `bg`.
- **Shadow Strategy:** card shadow in light, 1px line in the dark.
- **Border:** none visible in light.
- **Internal Padding:** 20px for text and forms, 16px in rows (14px on narrow ones).
- **Rows:** at least 56px high, with an icon or avatar, a title (600), a detail in `muted` and something at the end. A row that opens something is one button or link and has no other control in it.

### Inputs / Fields
- **Style:** surface, 1px `field` line, 10px corners; 48px high on phones and 44px from `lg`. The label is above, the hint below in `muted`.
- **Focus:** the line and a 1px outline in accent, together 2px.
- **Error:** the line and the text of the field turn `alert`, and a notice says what to do.
- **While saving:** fields are read-only rather than disabled, so they keep their text and the focus.
- **Folded parts:** a line with a label, a summary of what's inside and a chevron. What's in it stays there when it's folded.

### Navigation
- **Phone:** the bottom bar, as in Layout. Account and "back to your groups" are in the header.
- **Computer:** section tabs in uppercase on a tray, with the current one in solid accent. The sidebar lists all groups with the viewer's balance in each; the current one is a white card there, not solid accent.

### Money
An amount with its sign raised (see Typography). The sentence above or next to it says the direction ("You are owed", "you borrowed"), so colour is never the only sign. At zero there's a sentence instead: "You're settled up".

### Dialogs
One dialog, three places. The elements are the same in each, so nothing typed is lost when the window changes size.
- **Phone and tablet:** a sheet from the bottom, up to 40rem wide and 92% of the height, over a backdrop. Long forms are as high as the screen. One that takes the place of another doesn't slide.
- **Computer, on a page with a details column:** a panel in that column, without a backdrop. The page next to it can still be used.
- **Computer, elsewhere:** in the middle of the screen, 28rem or 36rem wide.
- **Inside:** a title and Close at the top, content that scrolls, and buttons at the bottom above a 2px rule. The main one is last and gets twice the room.
- **Keyboard:** Escape closes the topmost. Tab stays inside, except in the side panel. The focus goes back to what opened it.
- **Unsaved input:** closing, opening something else in its place, or leaving the group first asks in words what would be lost ("Close this without saving? What you entered will be lost."), in the browser's own confirmation. Nothing is asked if nothing changed.

### Notices and confirmations
- **Notice:** a tray with an icon and an optional small button; amber when something's wrong or uncertain. Errors are read out when they appear.
- **Confirmation:** a short line at the bottom with a tick in ink ("Recorded."), for five seconds. Not green.
- **Empty and loading:** a muted icon, a heading and a next step; or grey blocks in the place and size of what's coming.

### Charts
Bars in accent from zero, with 65% accent for months that aren't chosen and `field` for a second series. Amounts are next to the bars, or in a table for screen readers.

### App icon
A white "S" in Figtree 700 on Ledger Navy (#0a2d67), the same tile as in the sidebar and on the sign-in page. It has rounded corners in general and is square to the edge where the system cuts it. These files are the app's own work, rendered from the typeface and that colour:
- `public/icons/icon-192.png`
- `public/icons/icon-512.png`
- `public/icons/icon-maskable-512.png`
- `public/icons/apple-touch-icon.png`
- `src/app/favicon.ico` (three sizes)

There are no other raster images in the interface. The colours of the Google mark on the sign-in button, the black on white of a payment's QR code, and the dark photo viewer in both themes are fixed on purpose.

## Do's and Don'ts

### Do:
- **Do** say where someone stands in words and as one lead amount, before anything else about money.
- **Do** use the semantic colour names, so that light and dark both work.
- **Do** keep amounts tabular, and raise the currency sign from 18px up.
- **Do** split a card with the 2px rule or a tray.
- **Do** put `lg` on the shell and container queries on what's inside it.
- **Do** keep touch targets at 44px or more on phones, even if less is drawn.
- **Do** ask before anything that someone typed would be lost.
- **Do** check text at 4.5:1 and outlines of controls at 3:1 in both themes. On a tray, use `pressed-line` instead of `field`.

### Don't:
- **Don't** use green or red for anything but the viewer's own money: not for success, errors, deleting or debts between others.
- **Don't** fill anything with the accent to show that it's chosen, unless it's the current section, a tick, a switch or the bar of a chart.
- **Don't** put a card in a card.
- **Don't** use black, neutral greys, gradients, blur or glass.
- **Don't** set text below 12px, or use uppercase outside the three places above.
- **Don't** add drawings, emoji, mascots or jokes.
- **Don't** use anyone else's name, logo, pictures or copy, including that of the app that inspired the look.
