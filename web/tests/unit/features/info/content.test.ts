import { describe, expect, it } from 'vitest';

import { BRAND_PRIMARY, BRAND_SUPPORTING } from '@/content/brand';
import {
  type Block,
  cookiesContent,
  creditsContent,
  infoPages,
  MAX_DESCRIPTION_LENGTH,
  type PageContent,
  pricingContent,
  privacyContent,
} from '@/features/info';
import { GRIEVANCE_EMAIL, GRIEVANCE_OFFICER_NAME } from '@/lib/site/links';

function blockText(block: Block): string[] {
  switch (block.type) {
    case 'paragraph':
      return [block.text];
    case 'list':
      return [...block.items];
    case 'callout':
      return [block.title ?? '', block.text];
    case 'faq':
      return [block.question, ...block.answer];
    case 'steps':
      return block.items.flatMap(item => [item.title, item.body]);
    case 'definitions':
      return block.items.flatMap(item => [item.term, item.description]);
  }
}

function allText(page: PageContent): string[] {
  return [
    page.title,
    page.description,
    page.intro,
    page.heading.text,
    page.heading.human ?? '',
    ...page.sections.flatMap(section => [
      section.heading,
      section.human ?? '',
      ...section.blocks.flatMap(blockText),
    ]),
  ];
}

// Phrases that would claim the site does something it does not (positive statements only;
// "we do not use analytics" is allowed and expected).
const falseClaims: RegExp[] = [
  /\bwe (?:use|run|collect|enable|deploy)\b[^.]{0,40}\b(?:analytics|advertis\w*|ads|tracking pixels?|a\/b test\w*)/i,
  /\b(?:analytics|advertising|marketing) cookies (?:help|are used|we use)/i,
  /\bwe (?:share|sell) [^.]{0,40}\bwith (?:advertisers|marketers)/i,
  /\bmarketing communications\b/i,
];

describe('info page content', () => {
  it('has the six pages with unique slugs', () => {
    const slugs = infoPages.map(page => page.slug);
    expect(slugs).toEqual(['about', 'how-it-works', 'faq', 'privacy', 'terms', 'cookies']);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it.each(infoPages.map(page => [page.slug, page] as const))(
    '%s has a title and intro',
    (_slug, page) => {
      expect(page.title.trim()).not.toBe('');
      expect(page.eyebrow.trim()).not.toBe('');
      expect(page.heading.text.trim()).not.toBe('');
      expect(page.intro.trim()).not.toBe('');
      expect(page.sections.length).toBeGreaterThan(0);
    },
  );

  it.each(infoPages.map(page => [page.slug, page] as const))(
    '%s has a description of at most the allowed length',
    (_slug, page) => {
      expect(page.description.length).toBeGreaterThan(40);
      expect(page.description.length).toBeLessThanOrEqual(MAX_DESCRIPTION_LENGTH);
    },
  );

  it.each(infoPages.map(page => [page.slug, page] as const))(
    '%s has unique kebab-case section ids',
    (_slug, page) => {
      const ids = page.sections.map(section => section.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      for (const section of page.sections) expect(section.blocks.length).toBeGreaterThan(0);
    },
  );

  it('gives each legal page a summary callout and the update date', () => {
    for (const slug of ['privacy', 'terms', 'cookies']) {
      const page = infoPages.find(p => p.slug === slug);
      expect(page?.updated).toBe(slug === 'privacy' ? '2026-12-15' : '2026-11-26');
      const hasSummary = page?.sections.some(section =>
        section.blocks.some(block => block.type === 'callout' && block.tone === 'summary'),
      );
      expect(hasSummary).toBe(true);
    }
  });

  it('has 12 to 16 FAQ questions', () => {
    const faq = infoPages.find(page => page.slug === 'faq');
    const questions =
      faq?.sections.flatMap(s => s.blocks).filter(block => block.type === 'faq') ?? [];
    expect(questions.length).toBeGreaterThanOrEqual(12);
    expect(questions.length).toBeLessThanOrEqual(16);
  });

  it('never claims analytics, advertising or tracking that the site does not have', () => {
    for (const page of infoPages) {
      for (const text of allText(page)) {
        for (const pattern of falseClaims) {
          expect(text, `${page.slug}: ${pattern}`).not.toMatch(pattern);
        }
      }
    }
  });

  it('contains no emoji and no long dashes', () => {
    for (const page of infoPages) {
      for (const text of allText(page)) {
        expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
        expect(text).not.toMatch(/—/);
      }
    }
  });

  it('does not say that every vote moves or updates the ratings', () => {
    for (const page of infoPages) {
      for (const text of allText(page)) {
        expect(text, page.slug).not.toMatch(
          /\bevery vote\b[^.]{0,30}\b(?:moves?|updates?|feeds?)\b/i,
        );
        expect(text, page.slug).not.toMatch(/\beach vote (?:updates|moves)\b/i);
        expect(text, page.slug).not.toMatch(/\bvotes feed (?:a|the) public elo/i);
      }
    }
  });

  it('prints the complaint address, and the Grievance Officer line only for a real name', () => {
    const terms = infoPages.find(page => page.slug === 'terms');
    const text = terms ? allText(terms).join('\n') : '';
    expect(text).toContain(GRIEVANCE_EMAIL);
    // No invented person and no visible placeholder: a real name, or no line.
    expect(GRIEVANCE_OFFICER_NAME).not.toMatch(/[[\]]/);
    if (GRIEVANCE_OFFICER_NAME.trim() === '') {
      expect(text).not.toContain('Grievance Officer:');
    } else {
      expect(text).toContain(`Grievance Officer: ${GRIEVANCE_OFFICER_NAME}`);
    }
  });

  it('says in the privacy page that providers set their own rules for prompts', () => {
    const privacy = infoPages.find(page => page.slug === 'privacy');
    const text = privacy ? allText(privacy).join('\n') : '';
    expect(text).toMatch(/do not control whether a model provider keeps a prompt/);
  });

  it('Pricing says free during the beta, is not in the editorial list and obeys the page rules', () => {
    expect(infoPages.map(page => page.slug)).not.toContain('pricing');
    expect(pricingContent.slug).toBe('pricing');
    expect(pricingContent.description.length).toBeGreaterThan(40);
    expect(pricingContent.description.length).toBeLessThanOrEqual(MAX_DESCRIPTION_LENGTH);
    const text = allText(pricingContent).join('\n');
    expect(text).toMatch(/free during the beta/i);
    expect(text).toMatch(/credit card/i);
    expect(text).not.toMatch(/\p{Extended_Pictographic}|—/u);
    expect(text).not.toMatch(/\b(testimonial|trusted by|\d+ (?:users|teams))\b/i);
    const ids = pricingContent.sections.map(section => section.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('privacy names the real API host and no longer says Azure', () => {
    const privacy = allText(privacyContent).join('\n');
    expect(privacy).toMatch(/Cloudflare Containers/);
    expect(privacy).not.toMatch(/Azure/);
  });

  it('privacy and cookies disclose the breach check and no longer mention a CDN for fonts', () => {
    const privacy = allText(privacyContent).join('\n');
    expect(privacy).toMatch(/pwnedpasswords\.com/);
    expect(privacy).toMatch(/Who is responsible/);
    expect(privacy).toMatch(/DualMind Labs/);
    expect(privacy).not.toMatch(/load fonts or code libraries from a content delivery network/);
    const cookies = allText(cookiesContent).join('\n');
    expect(cookies).not.toMatch(/load fonts or code libraries from a content delivery network/);
    expect(cookies).toMatch(/only while the Arena is in pre-launch preview/i);
  });

  it('keeps the credits page out of the editorial list but gives it a heading and description', () => {
    expect(infoPages.map(page => page.slug)).not.toContain('credits');
    expect(creditsContent.slug).toBe('credits');
    expect(creditsContent.description.length).toBeLessThanOrEqual(MAX_DESCRIPTION_LENGTH);
  });

  it('uses en-US spelling in info copy', () => {
    for (const page of [...infoPages, creditsContent]) {
      for (const text of allText(page)) {
        // "licence" (noun, British) is wrong; "license" is right.
        expect(text, page.slug).not.toMatch(/\blicences?\b/i);
        expect(text, page.slug).not.toMatch(/\b(optimis|recognis|colour|behaviour)/i);
      }
    }
  });

  it('About does not name internal services and links the credits and the repository', () => {
    const about = infoPages.find(page => page.slug === 'about');
    const text = about ? allText(about).join('\n') : '';
    expect(text).not.toMatch(/\.NET|Supabase|Cloudflare/);
    expect(text).toContain('(/credits/)');
    expect(text).toContain('https://github.com/dualmindlabs/DualMind_UI');
    expect(text).toContain('support@dualmindlab.tech');
  });

  it('has one brand line pair', () => {
    expect(BRAND_PRIMARY).toBe('Two models. One prompt. You decide.');
    expect(BRAND_SUPPORTING.length).toBeLessThan(70);
  });
});
