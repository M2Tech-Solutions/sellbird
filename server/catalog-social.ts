// ── The shipped social playbooks, carried over from the original project ──
// The same five markdown playbooks, embedded so the Social screen reads the
// same list. The user's own edits live in Your company.

export const PLATFORMS = ["linkedin", "instagram", "facebook", "x"];
export const PLATFORM_LABELS: Record<string, string> = {
  linkedin: "LinkedIn", instagram: "Instagram", facebook: "Facebook", x: "X",
};
export const PLATFORM_LIMITS: Record<string, number> = { x: 280, linkedin: 3000, instagram: 2200, facebook: 2000 };
export const MAX_WAITING = 20;

export const SOCIAL_PLAYBOOKS: Array<{ key: string; name: string; platforms: string[]; cadence: string; summary: string; text: string }> = [
  {
    key: "customer_questions", name: "Customer questions", platforms: "linkedin, facebook, instagram, x".split(", "), cadence: "One a week", summary: "Answer one question customers really ask, so the answer is useful without calling you",
    text: `# Customer questions

Take one question the user hears all the time and answer it properly. The reader should be able to act on the answer without ever contacting the user. That is what makes them remember who told them.

## Where the question comes from

In this order: the user's own replies and leads in Sellbird (what people actually asked), the questions on their mentions, then what the user tells you. Do not make up a question nobody asked.

## Shape

1. The question, in the customer's words.
2. The short answer first.
3. The one thing people get wrong, and what to check.
4. When they do need a professional. One line.

## By platform

- **LinkedIn:** 80 to 150 words. One idea. Short lines.
- **Facebook:** 50 to 100 words.
- **Instagram:** the short answer and the one check, in three or four lines.
- **X:** the short answer alone, under 280 characters. No thread unless the user asks.

## Do not

- Give legal, medical, financial or safety advice beyond what the user's trade covers
- State a price, a regulation or a statistic unless the user gave it to you
- End with "DM us" on every post. Once in three is plenty`,
  },
  {
    key: "finished_work", name: "Finished work", platforms: "linkedin, facebook, instagram".split(", "), cadence: "One post for each finished job worth showing", summary: "A before and after of a job you just completed, with one detail only you would know",
    text: `# Finished work

Show a job that is done. Proof beats claims: one real job says more than any line about quality.

## What you need from the user before drafting

- Which job, where (the neighbourhood or town, never the street address), and what was wrong
- One detail that made it hard or interesting
- Photos, and that the customer is happy for them to be shown

Never invent a job, a number or a customer. If you do not have a real one, ask for one and draft nothing.

## Shape

1. The place and the problem, in one line.
2. What was done, with the one detail.
3. How long it took or what changed for the customer.
4. One line for the next person with the same problem. No hard sell.

## By platform

- **LinkedIn:** 60 to 120 words. Lead with the problem. Speak to the people who hire you (owners, managers), not to the public at large.
- **Facebook:** 40 to 80 words, plainer and warmer. Name the town.
- **Instagram:** the photos carry it. Two or three short lines, then at most five tags that a local would search for.

## Media note

Say which photos go with the post and in what order (before first), in the media note. Sellbird stores no images.

## Do not

- Name the customer or show a house number or a face without their say-so
- Say "best", "top rated" or "number one"
- Use more than one exclamation mark, or any emoji the user would not type themselves`,
  },
  {
    key: "local_and_seasonal", name: "Local and seasonal", platforms: "facebook, instagram, linkedin".split(", "), cadence: "When something happens: a storm, a deadline, a season", summary: "A timely note tied to something happening where your customers are",
    text: `# Local and seasonal

Something is happening where the user's customers are: the first freeze, a hail storm, a filing deadline, the start of a school term. Say the one useful thing about it.

## Timing and care

- Draft it when the event is near or just happened. A week late is too late: tell the user instead.
- After damage or a hard event, lead with what helps people. Never sound pleased about it, and never offer a "storm special".
- Only refer to an event the user told you about or that you can see in their own leads and replies. Do not guess the weather.

## Shape

1. What is happening, and where.
2. The one thing to check or do this week.
3. What the user can do about it, in one line.

## By platform

- **Facebook:** 40 to 90 words. Name the town or area.
- **Instagram:** two or three lines and a photo the user took.
- **LinkedIn:** 60 to 120 words, for the owners and managers who have to plan for it.

## Do not

- Create urgency that is not real
- Mention prices or discounts
- Post about a tragedy at all unless the user asks, in so many words`,
  },
  {
    key: "proof", name: "In their words", platforms: "linkedin, facebook, instagram".split(", "), cadence: "When a customer says something worth repeating, with their permission", summary: "A customer's own words about working with you, quoted exactly and with their say-so",
    text: `# In their words

A customer said something good. Quote it, exactly, and say what the job was.

## Before drafting

- The words must be the customer's, copied exactly. Never tidy, shorten in a way that changes the meaning, or write one yourself.
- The user must tell you the customer agreed to be quoted, and how they want to be named (full name, first name and town, or the business name).
- A good place to find one: replies in Sellbird, and mentions marked as praise. Ask the user to get permission before you draft.

## Shape

1. The quote, in quotation marks.
2. Who said it, as they agreed to be named.
3. One line on what the job was.

## By platform

- **LinkedIn:** the quote, the name, one line of context. Under 80 words.
- **Facebook:** the same, warmer.
- **Instagram:** the quote as the first line. The user adds the image.

## Do not

- Quote a private message without permission
- Add "another happy customer"
- Use a review from a review site unless the user confirms they may reuse it`,
  },
  {
    key: "what_we_learned", name: "What we learned", platforms: "linkedin, x".split(", "), cadence: "One or two a month", summary: "One honest lesson from running the business, told as it happened",
    text: `# What we learned

A short, true account of something the user got wrong or figured out. It is written in the first person, in the user's voice, for peers and buyers who like to know who they are dealing with.

## What you need from the user

The story, from them. Ask: what happened, what did you expect, what did you change. If they have no story this month, draft nothing. A made-up lesson reads as made up.

## Shape

1. What happened, plainly. One or two sentences.
2. What they thought at the time.
3. What they do differently now.
4. Stop. No moral, no question to the audience.

## By platform

- **LinkedIn:** 100 to 180 words. No one-word lines, no "Here's the thing".
- **X:** the turn of the story in one post, under 280 characters.

## Do not

- Blame a customer, a supplier or a competitor, named or not
- Turn the last line into a pitch
- Write in a voice the user would not use out loud`,
  },
];
