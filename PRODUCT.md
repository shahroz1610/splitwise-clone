# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One person's own app, for the groups they share costs with: a flat, a trip, a family. (Confirmed: "this is personal app, but I want multi-group".)
Members sign in, or are only a name in the group until they do. Some only pick what they had through a link, without an account.
Inferred: expenses are mostly added on a phone, right after paying; balances, corrections and settling are done on a phone or a computer.

## Product Purpose

Keep track of who paid what for whom, and get everyone paid back. It works when each person can see at once where they stand, believes the number, and knows whom to pay how much.

## Positioning

Everything is available to everyone in the group, without a paid tier: receipts, items, currencies, repeating expenses, charts and export.

## Operating Context

- Phone (installed as an app, also offline) and computer.
- Groups have one currency each; expenses can be paid in another. Seed data uses EUR and INR.
- In INR groups people pay each other in their own UPI app. This app never moves money: it records payments.

## Capabilities and Constraints

- Splits: equally, exact amounts, percentages, shares, by item. Several payers. Money back. Repeating expenses. Photos and scanning of receipts. Comments. Reminders and notifications. Export and Splitwise import. Restore of what was deleted.
- Next.js, Tailwind and Supabase; no extra UI library.
- Not there yet: leaving or deleting a group.

## Brand Commitments

- Name: Splitwisely.
- The user made the look of fold.money binding for colours, type and cards, without its drawings and jokes. Fold's name, logo, pictures and copy are never used.

## Evidence on Hand

Seeded demo groups "Flat 12" (EUR) and "Goa trip" (INR). There are no testimonials, user numbers or customers; never make any up.

## Product Principles

1. The amount that matters to the person looking comes first, in words and as a number.
2. Never lose what someone typed, and never record money twice without asking.
3. Say what is uncertain: old data, unsent expenses, unclear amounts.
4. The common case is quick; everything else is one step away, not gone.

## Accessibility & Inclusion

WCAG 2.2 AA is the target (inferred): contrast, keyboard, screen readers, touch targets of 44 px on phones, reduced motion, light and dark.
