/**
 * @fileoverview Tests for effect records — one shape for document
 * `ukm:UnappliedEffect` and feed `ukm:Effect` — provision matching at a
 * path-segment boundary (whole-item effects kept, citation prefixes not
 * targets), the one-way match against an enclosing element, the indexed match
 * against a set of contained paths (a lookup's work counted and timed as the
 * paths grow), and outstanding-first order.
 * @module tests/services/legislation/clml/effects.test
 */

import { describe, expect, it } from 'vitest';
import { parseChangesFeed } from '@/services/legislation/atom/changes-feed.js';
import {
  CitedPaths,
  effectCites,
  effectEncloses,
  effectMadeBy,
  effectTouches,
  parseEffect,
  sortOutstandingFirst,
} from '@/services/legislation/clml/effects.js';
import { readMetadata } from '@/services/legislation/clml/metadata.js';
import { parseItemInput } from '@/services/legislation/provision-path.js';
import type { EffectRecord } from '@/services/legislation/types.js';
import { findDescendant, legislationPath, parseXml } from '@/services/legislation/xml.js';
import { fixture } from '../../../helpers/upstream.js';

function effectsOf(name: string): EffectRecord[] {
  return readMetadata(parseXml(fixture(`clml/${name}`), 'a document')).unappliedEffects;
}

const NS = 'xmlns:ukm="http://www.legislation.gov.uk/namespaces/metadata"';

function effect(xml: string): EffectRecord {
  const root = parseXml(`<root ${NS}>${xml}</root>`, 'x');
  const el = findDescendant(
    root,
    (e) => e.name === 'ukm:Effect' || e.name === 'ukm:UnappliedEffect',
  );
  if (!el) throw new Error('no effect');
  return parseEffect(el);
}

describe('parseEffect', () => {
  it('parses a recorded unapplied effect with every field', () => {
    const effects = effectsOf('ukpga-2018-12-section-45.xml');
    const s45 = effects.find((e) => e.affected.provisions_label === 's. 45(2)(f)');
    expect(s45).toEqual({
      effect_id: 'key-b2f16c7ececa7c327dbbc12f65cf8aa8',
      type: 'word substituted',
      applied: false,
      requires_applied: true,
      outstanding: true,
      affected: {
        item: 'ukpga/2018/12',
        id_uri: 'https://www.legislation.gov.uk/id/ukpga/2018/12',
        title: 'Data Protection Act 2018',
        provisions_label: 's. 45(2)(f)',
        provisions: [
          {
            label: 's. 45(2)(f)',
            uri: 'https://www.legislation.gov.uk/id/ukpga/2018/12/section/45/2/f',
          },
        ],
      },
      affecting: expect.objectContaining({
        item: 'uksi/2026/386',
        provisions_label: 'Sch. 2 para. 23(2)(3)',
      }),
      commencement_authority: [
        {
          label: 'reg. 1(2)',
          uri: 'https://www.legislation.gov.uk/id/uksi/2026/386/regulation/1/2',
        },
      ],
      savings: [],
      in_force: [{ date: '2026-09-30', qualification: 'wholly in force', applied: false }],
      extent: 'same as affected',
      modified: '2026-09-25T14:19:14Z',
    });
  });

  it('marks an unapplied effect applied:false even if its attributes say otherwise', () => {
    const e = effect(
      '<ukm:UnappliedEffect EffectId="k" Type="repealed" Applied="true" RequiresApplied="true"/>',
    );
    expect(e.applied).toBe(false);
    expect(e.outstanding).toBe(true);
  });

  it('an effect that needs no text change is not outstanding', () => {
    const e = effect('<ukm:UnappliedEffect EffectId="k" Type="savings" RequiresApplied="false"/>');
    expect(e).toMatchObject({ applied: false, requires_applied: false, outstanding: false });
  });

  it('a feed effect already applied is not outstanding', () => {
    const e = effect(
      '<ukm:Effect EffectId="k" Type="inserted" Applied="true" RequiresApplied="true"/>',
    );
    expect(e).toMatchObject({ applied: true, outstanding: false });
  });

  it('a feed effect that omits Applied but requires a change is outstanding', () => {
    const e = effect('<ukm:Effect EffectId="k" Type="inserted" RequiresApplied="true"/>');
    expect(e.applied).toBeUndefined();
    expect(e.outstanding).toBe(true);
  });

  it('counts an unreported Applied or RequiresApplied toward outstanding, never an explicit no', () => {
    const bare = effect('<ukm:Effect EffectId="k" Type="inserted"/>');
    expect(bare).not.toHaveProperty('applied');
    expect(bare).not.toHaveProperty('requires_applied');
    expect(bare.outstanding).toBe(true);
    const noChange = effect('<ukm:Effect EffectId="k" Type="savings" RequiresApplied="false"/>');
    expect(noChange.outstanding).toBe(false);
  });

  it('keeps the Welsh flags, Missing sections, and Notes; falls back to URI for the id', () => {
    const e = effect(
      '<ukm:Effect URI="http://www.legislation.gov.uk/id/effect/x" Type="inserted" Applied="false" RequiresApplied="true" RequiresWelshApplied="true" WelshApplied="false" Notes="Not yet in force" AffectingEffectsExtent="E+W">' +
        '<ukm:AffectedProvisions><ukm:Section URI="http://www.legislation.gov.uk/id/anaw/2016/1/section/198A" Missing="true">s. 198A</ukm:Section></ukm:AffectedProvisions>' +
        '<ukm:Savings><ukm:Section URI="http://www.legislation.gov.uk/id/wsi/2019/110/regulation/5">reg. 5</ukm:Section></ukm:Savings>' +
        '<ukm:InForceDates><ukm:InForce Prospective="true" CommencingURI="http://www.legislation.gov.uk/id/asc/2026/5/section/1"/></ukm:InForceDates>' +
        '</ukm:Effect>',
    );
    expect(e).toMatchObject({
      effect_id: 'http://www.legislation.gov.uk/id/effect/x',
      welsh_requires_applied: true,
      welsh_applied: false,
      notes: 'Not yet in force',
      extent: 'E+W',
      affected: {
        provisions: [
          {
            label: 's. 198A',
            uri: 'https://www.legislation.gov.uk/id/anaw/2016/1/section/198A',
            missing: true,
          },
        ],
      },
      savings: [
        { label: 'reg. 5', uri: 'https://www.legislation.gov.uk/id/wsi/2019/110/regulation/5' },
      ],
      in_force: [
        {
          prospective: true,
          commencing_uri: 'https://www.legislation.gov.uk/id/asc/2026/5/section/1',
        },
      ],
    });
  });

  it('omits the in-force date of a recorded effect that has none', () => {
    const effects = effectsOf('ukpga-2018-12-section-45.xml');
    const undated = effects.filter((e) => e.in_force.every((f) => f.date === undefined));
    expect(undated.length).toBeGreaterThan(0);
    for (const e of undated) for (const f of e.in_force) expect(f).not.toHaveProperty('date');
  });

  it('reads the recorded Welsh-item effects with their Welsh flags', () => {
    const effects = effectsOf('anaw-2016-1-section-1-welsh.xml');
    expect(effects).toHaveLength(6);
    expect(effects.every((e) => e.welsh_requires_applied === true)).toBe(true);
    const missing = effects.find((e) => e.affected.provisions_label === 's. 198A');
    expect(missing?.affected.provisions[0]?.missing).toBe(true);
  });

  it('reads a recorded section range as one reference with its start, end, and missing end', () => {
    const effects = effectsOf('anaw-2016-1-section-1-welsh.xml');
    const range = effects.find((e) => e.affected.provisions_label === 's. 186A-186C');
    expect(range?.affected.provisions).toEqual([
      {
        label: 's. 186A-186C',
        uri: 'https://www.legislation.gov.uk/id/anaw/2016/1/section/186A',
        up_to: 'https://www.legislation.gov.uk/id/anaw/2016/1/section/186C',
        missing: true,
      },
    ]);
  });

  it('keeps sections and ranges in document order on every provision list', () => {
    const e = effect(
      '<ukm:Effect EffectId="k" Type="repealed"><ukm:AffectedProvisions>' +
        '<ukm:Section URI="http://www.legislation.gov.uk/id/ukpga/2018/12/section/64">s. 64</ukm:Section>, ' +
        '<ukm:SectionRange URI="http://www.legislation.gov.uk/id/ukpga/2018/12/section/65/2" UpTo="http://www.legislation.gov.uk/id/ukpga/2018/12/section/65/4">' +
        '<ukm:Section URI="http://www.legislation.gov.uk/id/ukpga/2018/12/section/65/2">s. 65(2)</ukm:Section>-<ukm:Section URI="http://www.legislation.gov.uk/id/ukpga/2018/12/section/65/4">(4)</ukm:Section>' +
        '</ukm:SectionRange></ukm:AffectedProvisions>' +
        '<ukm:Savings><ukm:SectionRange URI="http://www.legislation.gov.uk/id/uksi/2026/1/regulation/3" UpTo="http://www.legislation.gov.uk/id/uksi/2026/1/regulation/5" MissingStart="true">' +
        '<ukm:Section URI="http://www.legislation.gov.uk/id/uksi/2026/1/regulation/3">regs. 3</ukm:Section>-<ukm:Section URI="http://www.legislation.gov.uk/id/uksi/2026/1/regulation/5">5</ukm:Section>' +
        '</ukm:SectionRange></ukm:Savings></ukm:Effect>',
    );
    expect(e.affected.provisions).toEqual([
      { label: 's. 64', uri: 'https://www.legislation.gov.uk/id/ukpga/2018/12/section/64' },
      {
        label: 's. 65(2)-(4)',
        uri: 'https://www.legislation.gov.uk/id/ukpga/2018/12/section/65/2',
        up_to: 'https://www.legislation.gov.uk/id/ukpga/2018/12/section/65/4',
      },
    ]);
    expect(e.savings).toEqual([
      {
        label: 'regs. 3-5',
        uri: 'https://www.legislation.gov.uk/id/uksi/2026/1/regulation/3',
        up_to: 'https://www.legislation.gov.uk/id/uksi/2026/1/regulation/5',
        missing: true,
      },
    ]);
  });
});

describe('effectTouches', () => {
  const on = (uris: string[]): EffectRecord => ({
    effect_id: 'k',
    type: 'words substituted',
    outstanding: true,
    affected: {
      provisions: uris.map((uri) => ({
        label: uri,
        uri: `https://www.legislation.gov.uk/id/${uri}`,
      })),
    },
    affecting: { provisions: [] },
    commencement_authority: [],
    savings: [],
    in_force: [],
  });

  it('matches the provision itself and its descendants', () => {
    expect(
      effectTouches(on(['ukpga/2018/12/section/45']), 'affected', 'ukpga/2018/12/section/45'),
    ).toBe(true);
    expect(
      effectTouches(on(['ukpga/2018/12/section/45/2/f']), 'affected', 'ukpga/2018/12/section/45'),
    ).toBe(true);
  });

  it('never matches a sibling that shares a prefix', () => {
    expect(
      effectTouches(on(['ukpga/2018/12/section/45A']), 'affected', 'ukpga/2018/12/section/45'),
    ).toBe(false);
    expect(
      effectTouches(on(['ukpga/2018/12/section/450']), 'affected', 'ukpga/2018/12/section/45'),
    ).toBe(false);
  });

  it('does not match the same path on another item', () => {
    expect(
      effectTouches(on(['ukpga/2018/13/section/45']), 'affected', 'ukpga/2018/12/section/45'),
    ).toBe(false);
  });

  /**
   * legislation.gov.uk names one item by several paths: a pre-1963 Act by its calendar
   * year and its regnal year (two monarchs' for a session the Crown passed between), a
   * Welsh SI or NI Order in Council by uksi and by its own series. A provision is
   * matched below each path's own item prefix.
   */
  describe('an item named by another of its paths', () => {
    it.each([
      [
        'regnal URI, calendar target',
        'ukpga/Geo5/15-16/20/section/84/1',
        'ukpga/1925/20/section/84',
      ],
      [
        'calendar URI, regnal target',
        'ukpga/1955/19/section/70/4',
        'ukpga/Eliz2/3-4/19/section/70',
      ],
      ['Edw7and1Geo5', 'ukpga/Edw7and1Geo5/10/24/section/3', 'ukpga/1910/24/section/3'],
      ['Geo5and1Edw8', 'ukpga/Geo5and1Edw8/26/49/section/1', 'ukpga/1936/49/section/1/2'],
      ['Edw8and1Geo6', 'ukpga/Edw8and1Geo6/1/6/section/2/5', 'ukpga/1936/6/section/2'],
      ['Geo6and1Eliz2', 'ukpga/Geo6and1Eliz2/15-16/52/section/47/1A', 'ukpga/1952/52/section/47'],
      ['wsi URI, uksi target', 'wsi/2020/1609/regulation/16/2', 'uksi/2020/1609/regulation/16'],
      ['uksi URI, nisi target', 'uksi/1989/2405/article/3', 'nisi/1989/2405/article/3/1'],
    ])('matches the provision across the two paths: %s', (_case, uri, target) => {
      expect(effectTouches(on([uri]), 'affected', target)).toBe(true);
      expect(effectCites(on([uri]), 'affected', target)).toBe(true);
    });

    it.each([
      ['a sibling', 'ukpga/Geo5/15-16/20/section/85', 'ukpga/1925/20/section/84'],
      ['a prefix-sharing sibling', 'ukpga/Geo5/15-16/20/section/84A', 'ukpga/1925/20/section/84'],
      ['another chapter number', 'ukpga/Geo5/15-16/21/section/84', 'ukpga/1925/20/section/84'],
      ['another session', 'ukpga/Eliz2/4-5/19/section/1', 'ukpga/Eliz2/3-4/19/section/1'],
      ['a calendar year after 1962', 'ukpga/Eliz2/3-4/19/section/1', 'ukpga/1963/19/section/1'],
      ['another calendar year', 'ukpga/1955/20/section/1', 'ukpga/1956/20/section/1'],
      ['another series', 'ssi/2020/1609/regulation/16', 'uksi/2020/1609/regulation/16'],
      [
        'two series neither of them uksi',
        'wsi/2020/1609/regulation/16',
        'nisi/2020/1609/regulation/16',
      ],
      ['another type', 'ukla/1925/20/section/84', 'ukpga/1925/20/section/84'],
    ])('keeps other items apart: %s', (_case, uri, target) => {
      expect(effectTouches(on([uri]), 'affected', target)).toBe(false);
    });

    it('matches a range named under the regnal path across the calendar path', () => {
      const e = on([]);
      e.affected.provisions = [
        {
          label: 's. 1-5',
          uri: 'https://www.legislation.gov.uk/id/ukpga/Geo5/15-16/20/section/1',
          up_to: 'https://www.legislation.gov.uk/id/ukpga/Geo5/15-16/20/section/5',
        },
      ];
      const touched = ['section/3', 'section/5/2', 'section/6'].filter((p) =>
        effectTouches(e, 'affected', `ukpga/1925/20/${p}`),
      );
      expect(touched).toEqual(['section/3', 'section/5/2']);
    });

    it('reads a citation prefix across the two paths as a prefix, not a target', () => {
      const e = on(['ukpga/1955/19/section/70', 'ukpga/Eliz2/3-4/19/section/70/4']);
      const touched = ['section/70', 'section/70/4', 'section/70/4/a', 'section/70/1'].filter((p) =>
        effectTouches(e, 'affected', `ukpga/1955/19/${p}`),
      );
      expect(touched).toEqual(['section/70', 'section/70/4', 'section/70/4/a']);
    });

    it('keeps a whole-item effect for every provision of either path', () => {
      expect(effectTouches(on([]), 'affected', 'ukpga/Geo5/15-16/20/section/84')).toBe(true);
      expect(effectTouches(on([]), 'affected', 'ukpga/1925/20/section/84')).toBe(true);
    });

    it('finds the recorded section 84 effect of a calendar-year scan under the regnal path', () => {
      const recorded = parseChangesFeed(
        fixture('feeds/changes-unapplied-affected-ukpga-1925-20.feed'),
      ).effects;
      expect(
        recorded
          .filter((e) => effectTouches(e, 'affected', 'ukpga/1925/20/section/84'))
          .map((e) => [e.affected.item, e.affected.provisions_label]),
      ).toEqual([['ukpga/Geo5/15-16/20', 's. 84']]);
    });

    it('matches both URI forms of the recorded Air Force Act 1955 effects, each record keeping its own affected.item', () => {
      const recorded = parseChangesFeed(
        fixture('feeds/changes-unapplied-affected-ukpga-1955-19.feed'),
      ).effects;
      const matched = (target: string) =>
        recorded
          .filter((e) => effectTouches(e, 'affected', target))
          .map((e) => [e.affected.item, e.affected.provisions_label]);
      const S70 = [
        ['ukpga/1955/19', 's. 70(4)'],
        ['ukpga/1955/19', 'Act'],
        ['ukpga/1955/19', 'Act'],
        ['ukpga/1955/19', 's. 70(3)(ac)'],
        ['ukpga/1955/19', 's. 70(3A)-(3H)'],
        ['ukpga/1955/19', 's. 70(4)'],
        ['ukpga/1955/19', 's. 70(7)'],
        ['ukpga/Eliz2/3-4/19', 'specified amended provision(s)'],
        ['ukpga/Eliz2/3-4/19', 'specified amended provision(s)'],
      ];
      expect(matched('ukpga/1955/19/section/70')).toEqual(S70);
      expect(matched('ukpga/Eliz2/3-4/19/section/70')).toEqual(S70);
      // The URI forms a matched record names: calendar for the first, regnal for those gained.
      expect(
        recorded
          .filter((e) => effectCites(e, 'affected', 'ukpga/1955/19/section/70'))
          .map((e) => legislationPath(e.affected.provisions[0]?.uri)),
      ).toEqual([
        'ukpga/1955/19/section/70/4',
        'ukpga/Eliz2/3-4/19/section/70/3/ac',
        'ukpga/Eliz2/3-4/19/section/70/3A',
        'ukpga/Eliz2/3-4/19/section/70/4',
        'ukpga/Eliz2/3-4/19/section/70/7',
      ]);
    });

    it('finds the recorded effect on a two-monarch session’s section by its calendar path', () => {
      const recorded = parseChangesFeed(
        fixture('feeds/changes-affected-ukpga-1936-6.feed'),
      ).effects;
      expect(
        recorded
          .filter((e) => effectTouches(e, 'affected', 'ukpga/1936/6/section/2'))
          .map((e) => e.affected.provisions_label),
      ).toEqual(['s. 2(5)', 'specified amended provision(s)']);
    });

    it('finds the recorded effects of a Welsh SI asked for as uksi under its wsi URIs', () => {
      const recorded = parseChangesFeed(
        fixture('feeds/changes-affected-uksi-2020-1609.feed'),
      ).effects;
      expect(
        recorded
          .filter((e) => effectCites(e, 'affected', 'uksi/2020/1609/schedule/1/paragraph/3'))
          .map((e) => e.affected.provisions_label),
      ).toEqual(['Sch. 1 para. 3(6)', 'Sch. 1 para. 3(7)']);
    });
  });

  it('keeps a whole-item effect (no provision URI on that side) for every provision', () => {
    expect(effectTouches(on([]), 'affected', 'ukpga/2018/12/section/45')).toBe(true);
    const recorded = effectsOf('uksi-1985-2081-contents-made.xml')[0];
    expect(recorded).toMatchObject({ type: 'revoked', affected: { provisions: [] } });
    expect(effectTouches(recorded as EffectRecord, 'affected', 'uksi/1985/2081/regulation/1')).toBe(
      true,
    );
  });

  it('reads the side the direction names', () => {
    const e = on(['ukpga/2018/12/section/45']);
    e.affecting.provisions = [
      { label: 'x', uri: 'https://www.legislation.gov.uk/id/uksi/2026/386/regulation/2' },
    ];
    expect(effectTouches(e, 'affecting', 'uksi/2026/386/regulation/2')).toBe(true);
    expect(effectTouches(e, 'affecting', 'ukpga/2018/12/section/45')).toBe(false);
  });

  it('filters the recorded section 45 fragment to the three effects on s. 45', () => {
    const effects = effectsOf('ukpga-2018-12-section-45.xml');
    expect(effects).toHaveLength(7);
    const touching = effects.filter((e) =>
      effectTouches(e, 'affected', 'ukpga/2018/12/section/45'),
    );
    expect(touching.map((e) => e.affected.provisions_label)).toEqual([
      's. 45(2)(f)',
      's. 45(5)(c)(d)',
      's. 45(7)(b)',
    ]);
  });

  it('attributes a recorded section-range effect to its range, not the whole item', () => {
    const effects = effectsOf('anaw-2016-1-section-1-welsh.xml');
    const range = effects.find((e) => e.affected.provisions_label === 's. 186A-186C');
    expect(range).toBeDefined();
    expect(effectTouches(range as EffectRecord, 'affected', 'anaw/2016/1/section/1')).toBe(false);
    expect(effectTouches(range as EffectRecord, 'affected', 'anaw/2016/1/section/186B')).toBe(true);
  });

  it('never attributes an effect on an enclosing Part, Chapter or cross-heading to a section', () => {
    for (const container of [
      'ukpga/2006/46/part/3',
      'ukpga/2006/46/part/3/chapter/3',
      'ukpga/2006/46/part/3/chapter/3/crossheading/x',
    ]) {
      expect(effectTouches(on([container]), 'affected', 'ukpga/2006/46/section/29')).toBe(false);
    }
  });

  it('matches an ancestor of the provision named, at a segment boundary', () => {
    const onS45 = on(['ukpga/2018/12/section/45']);
    expect(effectTouches(onS45, 'affected', 'ukpga/2018/12/section/45/2')).toBe(true);
    expect(effectTouches(onS45, 'affected', 'ukpga/2018/12/section/45/2/f')).toBe(true);
    expect(effectTouches(onS45, 'affected', 'ukpga/2018/12/section/45A/2')).toBe(false);
    expect(effectTouches(onS45, 'affected', 'ukpga/2018/12/section/4')).toBe(false);
  });

  describe('citation prefixes', () => {
    const ITEM = 'ukpga/2006/46';
    const recorded = parseChangesFeed(
      fixture('feeds/changes-unapplied-affected-ukpga-2006-46.feed'),
    ).effects;
    /** Labels of the recorded effects naming a provision that touch `provision`, in feed order. */
    const touching = (provision: string) =>
      recorded
        .filter(
          (e) =>
            e.affected.provisions.length > 0 &&
            effectTouches(e, 'affected', `${ITEM}/${provision}`),
        )
        .map((e) => e.affected.provisions_label);
    const SCHEDULE_10 = [
      'Sch. 10 para. 6(1)(c)',
      'Sch. 10 para. 6(2D)',
      'Sch. 10 para. 7(2)(a)(ii)',
      'Sch. 10 para. 7(2)(b)(ii)',
      'Sch. 10 para. 7(2A)',
    ];

    it('records "Sch. 10 para. 6(1)(c)" as its schedule/10 prefix and its target', () => {
      const sch10 = recorded.find((e) => e.affected.provisions_label === 'Sch. 10 para. 6(1)(c)');
      expect(sch10?.affected.provisions.map((p) => p.uri)).toEqual([
        'https://www.legislation.gov.uk/id/ukpga/2006/46/schedule/10',
        'https://www.legislation.gov.uk/id/ukpga/2006/46/schedule/10/paragraph/6/1/c',
      ]);
    });

    it('never matches another provision under the prefix', () => {
      expect(touching('schedule/10/paragraph/1')).toEqual([]);
      expect(touching('schedule/10/paragraph/6')).toEqual([
        'Sch. 10 para. 6(1)(c)',
        'Sch. 10 para. 6(2D)',
      ]);
      expect(touching('schedule/10/paragraph/7/2/a')).toEqual(['Sch. 10 para. 7(2)(a)(ii)']);
      expect(touching('part/3/chapter/2')).toEqual([]);
      expect(touching('part/3/chapter/3')).toEqual(['Pt. 3 Ch. 3']);
    });

    it('still matches every effect inside a provision the prefix names', () => {
      expect(touching('schedule/10')).toEqual(SCHEDULE_10);
      expect(touching('part/3')).toEqual(['Pt. 3 Ch. 3']);
    });

    it('keeps a range cited under its prefix to the range', () => {
      expect(touching('schedule/7/paragraph/8')).toEqual(['Sch. 7 para. 5-11']);
      expect(touching('schedule/7/paragraph/1')).toEqual([]);
      expect(touching('schedule/7/paragraph/12')).toEqual([]);
      expect(touching('schedule/7')).toEqual(['Sch. 7 para. 5-11']);
    });

    it('keeps the recorded whole-item effects for every provision', () => {
      const whole = recorded.filter((e) => e.affected.provisions.length === 0);
      expect(whole.map((e) => e.affected.provisions_label)).toEqual(['Act', 'Act']);
      for (const provision of ['schedule/10/paragraph/1', 'part/3/chapter/2', 'section/29']) {
        for (const e of whole)
          expect(effectTouches(e, 'affected', `${ITEM}/${provision}`)).toBe(true);
      }
    });

    it('still matches everything under an effect naming one provision URI', () => {
      const onSchedule = on([`${ITEM}/schedule/10`]);
      expect(effectTouches(onSchedule, 'affected', `${ITEM}/schedule/10/paragraph/1`)).toBe(true);
      expect(effectTouches(onSchedule, 'affected', `${ITEM}/schedule/1`)).toBe(false);
    });

    it('reads the affecting side the same way', () => {
      const e = on([]);
      e.affecting.provisions = ['schedule/2', 'schedule/2/paragraph/3'].map((p) => ({
        label: 'Sch. 2 para. 3',
        uri: `https://www.legislation.gov.uk/id/uksi/2026/386/${p}`,
      }));
      expect(effectTouches(e, 'affecting', 'uksi/2026/386/schedule/2/paragraph/1')).toBe(false);
      expect(effectTouches(e, 'affecting', 'uksi/2026/386/schedule/2/paragraph/3/1')).toBe(true);
      expect(effectTouches(e, 'affecting', 'uksi/2026/386/schedule/2')).toBe(true);
    });
  });

  describe('ranges', () => {
    const ITEM = 'ukpga/2018/12';
    const range = (from: string, upTo: string, item = ITEM): EffectRecord => {
      const e = on([]);
      e.affected.provisions = [
        {
          label: `${from}-${upTo}`,
          uri: `https://www.legislation.gov.uk/id/${item}/${from}`,
          up_to: `https://www.legislation.gov.uk/id/${item}/${upTo}`,
        },
      ];
      return e;
    };
    const touched = (e: EffectRecord, provisions: string[], item = ITEM) =>
      provisions.filter((p) => effectTouches(e, 'affected', `${item}/${p}`));

    it('matches provisions between the endpoints, the endpoints, their descendants and ancestors', () => {
      const s65 = range('section/65/2', 'section/65/4');
      expect(
        touched(s65, [
          'section/65',
          'section/65/2',
          'section/65/2/a',
          'section/65/3',
          'section/65/3/b',
          'section/65/4',
          'section/65/4/c',
          'section/65/1',
          'section/65/5',
          'section/650',
          'section/66',
          'section/64/3',
          'section/65/a',
          'schedule/65/3',
        ]),
      ).toEqual([
        'section/65',
        'section/65/2',
        'section/65/2/a',
        'section/65/3',
        'section/65/3/b',
        'section/65/4',
        'section/65/4/c',
      ]);
    });

    it('orders numbered segments by number, then by suffix as inserted provisions sit', () => {
      const e = range('section/186A', 'section/186C');
      expect(
        touched(e, [
          'section/186',
          'section/186A',
          'section/186AA',
          'section/186B',
          'section/186C',
          'section/186D',
          'section/186ZA',
          'section/1',
          'section/1860',
        ]),
      ).toEqual(['section/186A', 'section/186AA', 'section/186B', 'section/186C']);
    });

    it('orders letters alphabetically, so an inserted (ma) falls between (m) and (n)', () => {
      const e = range('section/20/3/m', 'section/20/3/o');
      expect(
        touched(e, [
          'section/20/3/l',
          'section/20/3/m',
          'section/20/3/ma',
          'section/20/3/n',
          'section/20/3/p',
        ]),
      ).toEqual(['section/20/3/m', 'section/20/3/ma', 'section/20/3/n']);
    });

    it('reads roman numerals by value as well as by letter', () => {
      const low = range('section/5/1/a/i', 'section/5/1/a/iv');
      expect(
        touched(low, [
          'section/5/1/a/ii',
          'section/5/1/a/iii',
          'section/5/1/a/ia',
          'section/5/1/a/v',
        ]),
      ).toEqual(['section/5/1/a/ii', 'section/5/1/a/iii', 'section/5/1/a/ia']);
      const wide = range('section/5/1/a/ii', 'section/5/1/a/ix');
      expect(
        touched(wide, [
          'section/5/1/a/v',
          'section/5/1/a/viii',
          'section/5/1/a/x',
          'section/5/1/a/i',
        ]),
      ).toEqual(['section/5/1/a/v', 'section/5/1/a/viii']);
    });

    it('spans endpoints at different depths', () => {
      const e = range('schedule/2/paragraph/3/1', 'schedule/2/paragraph/5');
      expect(
        touched(e, [
          'schedule/2/paragraph/2',
          'schedule/2/paragraph/3',
          'schedule/2/paragraph/3/2',
          'schedule/2/paragraph/4',
          'schedule/2/paragraph/5/1',
          'schedule/2/paragraph/6',
          'schedule/3/paragraph/4',
          'schedule/2/part/1',
        ]),
      ).toEqual([
        'schedule/2/paragraph/3',
        'schedule/2/paragraph/3/2',
        'schedule/2/paragraph/4',
        'schedule/2/paragraph/5/1',
      ]);
    });

    describe('letter-prefixed numbers', () => {
      const IA = 'ukpga/1986/45';
      /** The Insolvency Act 1986's provisions in the order its contents list them on legislation.gov.uk. */
      const SCHEDULES = [
        'schedule/ZA1',
        'schedule/ZA2',
        'schedule/A1',
        'schedule/B1',
        'schedule/1',
        'schedule/2',
        'schedule/2A',
        'schedule/3',
        'schedule/4',
        'schedule/4ZZA',
        'schedule/4ZA',
        'schedule/4ZB',
        'schedule/4A',
        'schedule/5',
      ];
      const SECTIONS = [
        'section/A1',
        'section/A2',
        'section/A10',
        'section/A54',
        'section/A55',
        'section/1',
        'section/1A',
        'section/2',
      ];

      it('orders a double-z suffix first, as the Act numbers Schedule 4ZZA before 4ZA', () => {
        expect(
          touched(
            range('schedule/4', 'schedule/4A', IA),
            [
              'schedule/3',
              'schedule/4',
              'schedule/4ZZA',
              'schedule/4ZA',
              'schedule/4ZB',
              'schedule/4A',
              'schedule/4B',
              'schedule/5',
            ],
            IA,
          ),
        ).toEqual(['schedule/4', 'schedule/4ZZA', 'schedule/4ZA', 'schedule/4ZB', 'schedule/4A']);
      });

      it('matches a prefixed range at its endpoints and their descendants, never outside them', () => {
        expect(
          touched(
            range('section/A29', 'section/A32', IA),
            [
              'section/A29',
              'section/A29/1',
              'section/A32',
              'section/A32/2/a',
              'section/A28',
              'section/A33',
              'section/A3',
              'section/A290',
              'section/29',
              'section/30',
              'section/30A',
              'section/32',
            ],
            IA,
          ),
        ).toEqual(['section/A29', 'section/A29/1', 'section/A32', 'section/A32/2/a']);
      });

      it('never reads a prefix as a suffix: A30 and 30A are distinct and never swap', () => {
        expect(
          touched(range('section/29', 'section/32', IA), ['section/A30', 'section/30A'], IA),
        ).toEqual(['section/30A']);
        expect(touched(on([`${IA}/section/A30`]), ['section/30A', 'section/A30'], IA)).toEqual([
          'section/A30',
        ]);
        expect(touched(on([`${IA}/section/30A`]), ['section/A30', 'section/30A'], IA)).toEqual([
          'section/30A',
        ]);
      });

      it('orders by number below a prefixed segment', () => {
        expect(
          touched(
            range('schedule/B1/paragraph/3', 'schedule/B1/paragraph/9', IA),
            [
              'schedule/B1',
              'schedule/B1/paragraph/5',
              'schedule/B1/paragraph/9/1',
              'schedule/B1/paragraph/2',
              'schedule/B1/paragraph/10',
              'schedule/A1/paragraph/5',
              'schedule/1/paragraph/5',
            ],
            IA,
          ),
        ).toEqual(['schedule/B1', 'schedule/B1/paragraph/5', 'schedule/B1/paragraph/9/1']);
      });

      it('covers the interior of the recorded range s. A29-A32', () => {
        const recorded = parseChangesFeed(
          fixture('feeds/changes-affected-ukpga-1986-45-affecting-ukpga-2020-12-page-5.feed'),
        ).effects;
        const a29 = recorded.find((e) => e.affected.provisions_label === 's. A29-A32');
        expect(a29?.affected.provisions).toMatchObject([
          {
            uri: `https://www.legislation.gov.uk/id/${IA}/section/A29`,
            up_to: `https://www.legislation.gov.uk/id/${IA}/section/A32`,
          },
        ]);
        const labels = (provision: string) =>
          recorded
            .filter((e) => effectTouches(e, 'affected', `${IA}/${provision}`))
            .map((e) => e.affected.provisions_label);
        expect(labels('section/A30')).toEqual(['s. A29-A32']);
        expect(labels('section/A31/2')).toEqual(['s. A29-A32']);
        expect(labels('section/A33')).toEqual([]);
        expect(labels('section/30')).toEqual([]);
        expect(labels('section/A21')).toEqual(['s. A21']);
      });

      it('orders prefixed numbers before unprefixed ones, prefixes in insertion order', () => {
        for (const order of [SCHEDULES, SECTIONS]) {
          for (let i = 0; i + 2 < order.length; i += 1) {
            const [a, b, c] = order.slice(i, i + 3) as [string, string, string];
            const touches = (from: string, upTo: string, p: string) =>
              effectTouches(range(from, upTo, IA), 'affected', `${IA}/${p}`);
            expect(touches(a, c, b), `${b} inside ${a}-${c}`).toBe(true);
            expect(touches(a, b, c), `${c} outside ${a}-${b}`).toBe(false);
            expect(touches(b, c, a), `${a} outside ${b}-${c}`).toBe(false);
          }
        }
      });

      it('reads ZA1-B1 as holding A1 and its paragraphs, never Schedule 1', () => {
        expect(
          touched(
            range('schedule/ZA1', 'schedule/B1', IA),
            [
              'schedule/ZA2',
              'schedule/A1',
              'schedule/A1/paragraph/7',
              'schedule/B1/paragraph/14',
              'schedule/ZZA1',
              'schedule/1',
              'schedule/2A',
            ],
            IA,
          ),
        ).toEqual([
          'schedule/ZA2',
          'schedule/A1',
          'schedule/A1/paragraph/7',
          'schedule/B1/paragraph/14',
        ]);
        expect(touched(range('schedule/ZZA1', 'schedule/A1', IA), ['schedule/ZA1'], IA)).toEqual([
          'schedule/ZA1',
        ]);
      });

      it('spans a prefixed start to an unprefixed end', () => {
        expect(
          touched(
            range('section/A50', 'section/2', IA),
            [
              'section/A49',
              'section/A50',
              'section/A55',
              'section/1',
              'section/1A',
              'section/2',
              'section/2A',
              'section/3',
            ],
            IA,
          ),
        ).toEqual(['section/A50', 'section/A55', 'section/1', 'section/1A', 'section/2']);
      });

      it('orders a prefixed number by its suffix as well: A1 < A1A < A1B < A2', () => {
        expect(
          touched(
            range('section/A1', 'section/A2', IA),
            ['section/A1A', 'section/A1B', 'section/1A', 'section/A10', 'section/ZA1'],
            IA,
          ),
        ).toEqual(['section/A1A', 'section/A1B']);
        expect(
          touched(
            range('section/A1A', 'section/A1C', IA),
            ['section/A1', 'section/A1B', 'section/A2', 'section/1B'],
            IA,
          ),
        ).toEqual(['section/A1B']);
      });

      it('orders a prefixed segment below the top level, with endpoints at different depths', () => {
        expect(
          touched(
            range('schedule/ZA2', 'schedule/B1/paragraph/3', IA),
            [
              'schedule/A1',
              'schedule/A1/paragraph/7',
              'schedule/B1',
              'schedule/B1/paragraph/2',
              'schedule/B1/paragraph/3/1',
              'schedule/B1/paragraph/4',
              'schedule/ZA1',
              'schedule/1',
            ],
            IA,
          ),
        ).toEqual([
          'schedule/A1',
          'schedule/A1/paragraph/7',
          'schedule/B1',
          'schedule/B1/paragraph/2',
          'schedule/B1/paragraph/3/1',
        ]);
        expect(
          touched(range('schedule/2/paragraph/A1', 'schedule/2/paragraph/2'), [
            'schedule/2/paragraph/A2',
            'schedule/2/paragraph/A2/1',
            'schedule/2/paragraph/1',
            'schedule/2/paragraph/ZA1',
            'schedule/2/paragraph/3',
            'schedule/3/paragraph/1',
          ]),
        ).toEqual([
          'schedule/2/paragraph/A2',
          'schedule/2/paragraph/A2/1',
          'schedule/2/paragraph/1',
        ]);
      });
    });
  });
});

describe('effectEncloses', () => {
  const ITEM = 'ukpga/2006/46';
  const on = (...refs: (string | [string, string])[]): EffectRecord => ({
    effect_id: 'k',
    type: 'excluded',
    outstanding: true,
    affected: {
      provisions: refs.map((ref) =>
        typeof ref === 'string'
          ? { label: ref, uri: `https://www.legislation.gov.uk/id/${ITEM}/${ref}` }
          : {
              label: ref.join('-'),
              uri: `https://www.legislation.gov.uk/id/${ITEM}/${ref[0]}`,
              up_to: `https://www.legislation.gov.uk/id/${ITEM}/${ref[1]}`,
            },
      ),
    },
    affecting: { provisions: [] },
    commencement_authority: [],
    savings: [],
    in_force: [],
  });
  /** The enclosing elements, of those given, that the effect reaches. */
  const reached = (e: EffectRecord, enclosing: string[]) =>
    enclosing.filter((p) => effectEncloses(e, 'affected', `${ITEM}/${p}`));
  const CHAPTER_3 = ['part/3', 'part/3/chapter/3', 'part/3/chapter/3/crossheading/x'];

  it('reaches the element named and every element inside it', () => {
    expect(reached(on('part/3/chapter/3'), CHAPTER_3)).toEqual([
      'part/3/chapter/3',
      'part/3/chapter/3/crossheading/x',
    ]);
    expect(reached(on('part/3'), CHAPTER_3)).toEqual(CHAPTER_3);
  });

  it('does not reach from a sibling inside an enclosing element, or from another kind', () => {
    expect(reached(on('part/3/chapter/4'), CHAPTER_3)).toEqual([]);
    expect(reached(on('part/3/chapter/3/crossheading/y'), CHAPTER_3)).toEqual([]);
    expect(reached(on('part/4'), CHAPTER_3)).toEqual([]);
    expect(reached(on('section/29'), CHAPTER_3)).toEqual([]);
    expect(reached(on('schedule/3'), CHAPTER_3)).toEqual([]);
  });

  it('reaches through a range covering the element, never one with an end inside it', () => {
    expect(reached(on(['part/2', 'part/4']), CHAPTER_3)).toEqual(CHAPTER_3);
    expect(reached(on(['part/3/chapter/1', 'part/3/chapter/5']), CHAPTER_3)).toEqual([
      'part/3/chapter/3',
      'part/3/chapter/3/crossheading/x',
    ]);
    expect(reached(on(['part/3/chapter/4', 'part/5']), CHAPTER_3)).toEqual([]);
    expect(reached(on(['part/1', 'part/3/chapter/2']), CHAPTER_3)).toEqual([]);
    expect(reached(on(['part/4', 'part/6']), CHAPTER_3)).toEqual([]);
  });

  it('orders roman numerals by value, as pre-1963 Parts are numbered', () => {
    expect(reached(on(['part/II', 'part/IV']), ['part/III', 'part/V', 'part/I'])).toEqual([
      'part/III',
    ]);
  });

  it('reaches through a range whose start is a letter-prefixed number', () => {
    expect(reached(on(['part/A1', 'part/2']), ['part/A2', 'part/1', 'part/ZA1', 'part/3'])).toEqual(
      ['part/A2', 'part/1'],
    );
  });

  it('leaves a whole-item effect, and one on another item, unmatched', () => {
    expect(reached(on(), CHAPTER_3)).toEqual([]);
    const other = on('part/3');
    other.affected.provisions = [
      { label: 'Pt. 3', uri: 'https://www.legislation.gov.uk/id/ukpga/2006/47/part/3' },
    ];
    expect(reached(other, CHAPTER_3)).toEqual([]);
  });

  it('reaches an element named under the item’s other path, one-way as on its own path', () => {
    const regnal = (...paths: string[]): EffectRecord => {
      const e = on();
      e.affected.provisions = paths.map((p) => ({
        label: p,
        uri: `https://www.legislation.gov.uk/id/ukpga/Geo5/15-16/20/${p}`,
      }));
      return e;
    };
    const elements = ['part/II', 'part/II/crossheading/x', 'part/III'];
    const at = (e: EffectRecord) =>
      elements.filter((p) => effectEncloses(e, 'affected', `ukpga/1925/20/${p}`));
    expect(at(regnal('part/II'))).toEqual(['part/II', 'part/II/crossheading/x']);
    expect(at(regnal('part/II/crossheading/y'))).toEqual([]);
    expect(at(regnal('part/II', 'part/II/crossheading/x'))).toEqual(['part/II/crossheading/x']);
  });

  it('reads a recorded "Pt. 3 Ch. 3" citation as the Chapter alone, not its Part prefix', () => {
    const feed = parseChangesFeed(fixture('feeds/changes-unapplied-affected-ukpga-2006-46.feed'));
    const chapter = feed.effects.find((e) => e.affected.provisions_label === 'Pt. 3 Ch. 3');
    expect(chapter?.affected.provisions.map((p) => p.uri)).toEqual([
      'https://www.legislation.gov.uk/id/ukpga/2006/46/part/3',
      'https://www.legislation.gov.uk/id/ukpga/2006/46/part/3/chapter/3',
    ]);
    const e = chapter as EffectRecord;
    expect(reached(e, ['part/3', 'part/3/chapter/3'])).toEqual(['part/3/chapter/3']);
    expect(reached(e, ['part/3', 'part/3/chapter/2'])).toEqual([]);
    expect(effectTouches(e, 'affected', `${ITEM}/section/29`)).toBe(false);
  });

  it('finds the recorded Civil Procedure Rules effects on Part 77 and its first cross-heading', () => {
    const feed = parseChangesFeed(fixture('feeds/changes-unapplied-affected-uksi-1998-3132.feed'));
    const labels = (enclosing: string) =>
      feed.effects
        .filter((e) => effectEncloses(e, 'affected', `uksi/1998/3132/${enclosing}`))
        .map((e) => e.affected.provisions_label);
    expect(labels('part/77')).toEqual([
      'Pt. 77 Table of Contents',
      'Pt. 77 Table of Contents',
      'Pt. 77 Table of Contents',
    ]);
    expect(labels('part/77/crossheading/1')).toEqual([
      'Pt. 77 Table of Contents',
      'Pt. 77 Table of Contents',
      'Pt. 77 Table of Contents',
      'rule 77.3 heading',
    ]);
  });
});

describe('CitedPaths', () => {
  const ITEM = 'ukpga/2018/12';
  const id = (path: string) => `https://www.legislation.gov.uk/id/${path}`;
  /** A provision an effect cites, by its path from the item, or a range to `upTo`. */
  const cite = (from: string, upTo?: string, item = ITEM) => ({
    label: from,
    uri: id(from === '' ? item : `${item}/${from}`),
    ...(upTo ? { up_to: id(`${item}/${upTo}`) } : {}),
  });
  const citing = (
    provisions: { label: string; uri: string; up_to?: string }[],
    side: 'affected' | 'affecting' = 'affected',
  ): EffectRecord => ({
    effect_id: 'k',
    type: 'words substituted',
    outstanding: true,
    affected: { provisions: side === 'affected' ? provisions : [] },
    affecting: { provisions: side === 'affecting' ? provisions : [] },
    commencement_authority: [],
    savings: [],
    in_force: [],
  });
  const under = (item: string, paths: string[]) => paths.map((p) => `${item}/${p}`);

  it.each([
    ['the provision itself', under(ITEM, ['section/45']), [cite('section/45')], true],
    ['an ancestor of it', under(ITEM, ['section/45']), [cite('section/45/2/f')], true],
    ['a descendant of it', under(ITEM, ['section/45/2/f']), [cite('section/45')], true],
    [
      'siblings sharing its prefix',
      under(ITEM, ['section/45A', 'section/450', 'section/4']),
      [cite('section/45')],
      false,
    ],
    ['its path under another item', ['ukpga/2018/13/section/45'], [cite('section/45')], false],
    [
      'a number written with a leading zero and in lower case',
      under(ITEM, ['section/045a']),
      [cite('section/45A')],
      true,
    ],
    ['a word written in another case', under(ITEM, ['Section/45']), [cite('section/45')], false],
    [
      'a roman numeral of the same value',
      under(ITEM, ['section/5/1/a/iiii']),
      [cite('section/5/1/a/iv')],
      true,
    ],
    [
      'a paragraph letter after it',
      under(ITEM, ['section/20/3/ma']),
      [cite('section/20/3/m')],
      false,
    ],
    [
      'its calendar path, for an Act cited by its regnal path',
      ['ukpga/1955/19/section/70/4'],
      [cite('section/70', undefined, 'ukpga/Eliz2/3-4/19')],
      true,
    ],
    [
      'a calendar path from 1963, never a regnal path',
      ['ukpga/1963/2/section/1'],
      [cite('section/1', undefined, 'ukpga/Eliz2/11-12/2')],
      false,
    ],
    [
      'its Welsh SI path, for a UK SI',
      ['wsi/2019/419/regulation/5/2'],
      [cite('regulation/5', undefined, 'uksi/2019/419')],
      true,
    ],
    [
      'a provision inside a range',
      under(ITEM, ['section/65/3/b']),
      [cite('section/65/2', 'section/65/4')],
      true,
    ],
    [
      'a provision past a range',
      under(ITEM, ['section/65/5', 'section/66']),
      [cite('section/65/2', 'section/65/4')],
      false,
    ],
    [
      'any provision, for a reference naming the item',
      under(ITEM, ['schedule/3/paragraph/1']),
      [cite('')],
      true,
    ],
    [
      'only the target of a citation, never its prefix',
      under(ITEM, ['schedule/10/paragraph/1']),
      [cite('schedule/10'), cite('schedule/10/paragraph/6/1/c')],
      false,
    ],
    [
      'the target of a citation from above',
      under(ITEM, ['schedule/10/paragraph/6']),
      [cite('schedule/10'), cite('schedule/10/paragraph/6/1/c')],
      true,
    ],
    ['nothing, with no paths', [], [cite('section/45')], false],
    ['nothing, for an effect citing no provision', under(ITEM, ['section/45']), [], false],
  ] as const)(
    'matches %s as effectCites over every path does',
    (_, paths, provisions, expected) => {
      const effect = citing([...provisions]);
      expect(new CitedPaths([...paths]).cites(effect, 'affected')).toBe(expected);
      expect(paths.some((p) => effectCites(effect, 'affected', p))).toBe(expected);
    },
  );

  it('reads the side it is asked for', () => {
    const paths = new CitedPaths(under(ITEM, ['section/45/2']));
    const effect = citing([cite('section/45')], 'affecting');
    expect(paths.cites(effect, 'affecting')).toBe(true);
    expect(paths.cites(effect, 'affected')).toBe(false);
  });

  it('answers as effectCites over every path for fixed-seed random paths and references', () => {
    /** mulberry32 with a fixed seed: the same paths and references on every run. */
    let seed = 12345;
    const rand = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
    };
    const pick = <T>(xs: readonly T[]) => xs[rand(xs.length)] as T;
    const items = [
      'ukpga/2006/46',
      'ukpga/1955/18',
      'ukpga/Eliz2/3-4/18',
      'uksi/2019/419',
      'wsi/2019/419',
      'nisi/2019/419',
      'ukpga/1963/2',
      'ukpga/Eliz2/11-12/2',
    ];
    const kinds = ['section', 'Section', 'schedule', 'part', 'paragraph', 'crossheading', 'annex'];
    const values = [
      '1',
      '01',
      '2',
      '10',
      '45',
      '45A',
      '45a',
      '045a',
      'A1',
      'a1',
      'ZA1',
      '45ZA',
      '45za',
      'i',
      'ii',
      'iii',
      'iiii',
      'iv',
      'v',
      'ix',
      'x',
      'a',
      'b',
      'aa',
      'ma',
      'm',
      'n',
      'z',
      'za',
      'I',
      'IV',
      'mid',
      'body',
      '1.2',
      '99999999999999999999',
      '99999999999999999998',
    ];
    const segments = () =>
      Array.from({ length: 1 + rand(5) }, () => (rand(3) === 0 ? pick(kinds) : pick(values)));
    const mismatches: unknown[] = [];
    let matched = 0;
    for (let round = 0; round < 400; round += 1) {
      const item = pick(items);
      const paths = Array.from({ length: 1 + rand(40) }, () =>
        [rand(5) === 0 ? pick(items) : item, ...segments()].join('/'),
      );
      const index = new CitedPaths(paths);
      for (let k = 0; k < 10; k += 1) {
        const provisions = Array.from({ length: rand(4) }, () => {
          const at = rand(4) === 0 ? pick(items) : item;
          const from = segments();
          const range = rand(3) === 0;
          const upTo = range
            ? rand(2) === 0
              ? [...from.slice(0, -1), pick(values)]
              : segments()
            : [];
          return {
            label: 'x',
            uri: id(rand(15) === 0 ? at : [at, ...from].join('/')),
            ...(range ? { up_to: id([at, ...upTo].join('/')) } : {}),
          };
        });
        const effect = citing(provisions);
        const expected = paths.some((p) => effectCites(effect, 'affected', p));
        if (expected) matched += 1;
        if (index.cites(effect, 'affected') !== expected) mismatches.push({ paths, provisions });
      }
    }
    expect(mismatches).toEqual([]);
    /** The sample exercises both answers. */
    expect(matched).toBeGreaterThan(400);
    expect(matched).toBeLessThan(3_600);
  });

  /**
   * The regular-expression calls one answer makes, counted rather than timed: every segment
   * comparison `effectCites` makes parses both segments with one, so a count that stays flat as
   * the paths double compares no path segment by segment.
   */
  function execCalls(run: () => void): number {
    const exec = RegExp.prototype.exec;
    let calls = 0;
    RegExp.prototype.exec = function (this: RegExp, value: string) {
      calls += 1;
      return exec.call(this, value);
    };
    try {
      run();
    } finally {
      RegExp.prototype.exec = exec;
    }
    return calls;
  }

  /** `n` sections, each with two subsections, three paragraphs under each, and a heading. */
  const pathsOf = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      under(ITEM, [
        `section/${i + 1}`,
        `section/${i + 1}/heading`,
        ...[1, 2].flatMap((s) => [
          `section/${i + 1}/${s}`,
          ...['a', 'b', 'c'].map((p) => `section/${i + 1}/${s}/${p}`),
        ]),
      ]),
    ).flat();

  /** References to one provision: the provision itself, an ancestor, a descendant, one absent, and a citation's target. */
  const singles = [
    citing([cite('section/3/2/b')]),
    citing([cite('section/3')]),
    citing([cite('section/3/2/b/iv')]),
    citing([cite('section/999999/1')]),
    citing([cite('schedule/10'), cite('schedule/10/paragraph/6/1/c')]),
  ];
  /** What `singles` cite in any index of {@link pathsOf} from 125 sections up. */
  const SINGLE_ANSWERS = [true, true, true, false, false];

  it('answers a reference to one provision with a fixed amount of segment work, however many paths it holds', () => {
    const counts: number[] = [];
    for (let n = 125; n <= 8_000; n *= 2) {
      const index = new CitedPaths(pathsOf(n));
      expect(singles.map((e) => index.cites(e, 'affected'))).toEqual(SINGLE_ANSWERS);
      counts.push(
        execCalls(() => {
          for (const e of singles) index.cites(e, 'affected');
        }),
      );
    }
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts.every((c) => c === counts[0])).toBe(true);
    /** The count sees per-path work: effectCites over every path grows with them. */
    const absent = singles[3] as EffectRecord;
    const [few, many] = [pathsOf(125), pathsOf(8_000)];
    const small = execCalls(() => few.some((p) => effectCites(absent, 'affected', p)));
    const large = execCalls(() => many.some((p) => effectCites(absent, 'affected', p)));
    expect(large).toBeGreaterThan(32 * small);
  });

  /** Least thread CPU milliseconds per call of `run`, over `rounds` batches of `calls` calls. */
  function leastCpuMs(run: () => unknown, calls: number, rounds: number): number {
    let best = Number.POSITIVE_INFINITY;
    for (let round = 0; round < rounds; round += 1) {
      const started = process.threadCpuUsage();
      for (let call = 0; call < calls; call += 1) run();
      const elapsed = process.threadCpuUsage(started);
      best = Math.min(best, (elapsed.user + elapsed.system) / 1_000 / calls);
    }
    return best;
  }

  /**
   * The count above sees segment comparisons only; work over the paths done without a regular
   * expression (a scan of the keys) leaves it flat, so the lookups are also timed. Each size's
   * lookups take at most four times the thread CPU of the same lookups over 125 sections, by the
   * least of three pairs with the 125-section index timed again beside each size, and the bound
   * is checked before the next size runs; the paths grow 64-fold, which work done per path follows.
   */
  it('answers a reference to one provision in thread CPU under four times its cost over 125 sections, up to 8,000 sections', () => {
    const lookups = (index: CitedPaths) => () => {
      for (const e of singles) index.cites(e, 'affected');
    };
    const runBase = lookups(new CitedPaths(pathsOf(125)));
    /** Calls that bring one batch over 125 sections to about 2 ms of CPU, above the timer's resolution. */
    const calls = Math.ceil(2 / Math.max(leastCpuMs(runBase, 1, 3), 0.001));
    for (let n = 250; n <= 8_000; n *= 2) {
      const index = new CitedPaths(pathsOf(n));
      expect(singles.map((e) => index.cites(e, 'affected'))).toEqual(SINGLE_ANSWERS);
      const runSize = lookups(index);
      let growth = Number.POSITIVE_INFINITY;
      for (let pair = 0; pair < 3; pair += 1) {
        const baseMs = leastCpuMs(runBase, calls, 1);
        const sizeMs = leastCpuMs(runSize, calls, 1);
        growth = Math.min(growth, sizeMs / Math.max(baseMs, 0.000_1));
      }
      expect(growth).toBeLessThan(4);
    }
  }, 0);
});

/**
 * The affecting-item match of a counterpart scanned over the affected side's own feed: the
 * UK SI series publishes Welsh SIs and NI Orders in Council under its numbers, and effects
 * name those by their own type.
 */
describe('effectMadeBy', () => {
  const madeBy = (affecting: string | undefined): EffectRecord => ({
    effect_id: 'k',
    type: 'amended',
    outstanding: true,
    affected: { item: 'ukpga/1978/23', provisions: [] },
    affecting: { ...(affecting ? { item: affecting } : {}), provisions: [] },
    commencement_authority: [],
    savings: [],
    in_force: [],
  });
  const item = (path: string) => {
    const parsed = parseItemInput(path, { allowPartial: true });
    if (!parsed) throw new Error(`unparsed ${path}`);
    return parsed.item;
  };

  it.each([
    ['the same path', 'uksi/2001/958', 'uksi/2001/958'],
    ['a uksi path, its NI Order', 'uksi/1995/755', 'nisi/1995/755'],
    ['a uksi path, its Welsh SI', 'uksi/2001/2253', 'wsi/2001/2253'],
    ['a wsi path, its uksi record', 'wsi/2001/2253', 'uksi/2001/2253'],
    ['a nisi path, its uksi record', 'nisi/1995/755', 'uksi/1995/755'],
    ['a partial path, an item under it', 'ukpga/1996', 'ukpga/1996/62'],
    ['a partial uksi path, an NI Order of its year', 'uksi/1995', 'nisi/1995/757'],
    ['a partial uksi path, a Welsh SI of its year', 'uksi/2001', 'wsi/2001/3461'],
    ['a uksi type, any Welsh SI', 'uksi', 'wsi/2021/57'],
  ])('keeps %s', (_case, path, affecting) => {
    expect(effectMadeBy(madeBy(affecting), item(path))).toBe(true);
  });

  it.each([
    ['the next number', 'uksi/1995/755', 'uksi/1995/756'],
    ['the next number’s NI Order', 'uksi/1995/755', 'nisi/1995/757'],
    ['another year’s NI Order', 'uksi/1995/755', 'nisi/1996/755'],
    ['a number sharing a prefix', 'ukpga/1996/6', 'ukpga/1996/62'],
    ['another series', 'ssi/2001/1', 'uksi/2001/1'],
    ['two series neither of them uksi', 'wsi/1995/755', 'nisi/1995/755'],
    ['a partial wsi path, a uksi record', 'wsi/2001', 'uksi/2001/958'],
    ['a partial nisi path, a uksi record', 'nisi/1995', 'uksi/1995/756'],
    ['a calendar path, the regnal record', 'ukpga/1936/6', 'ukpga/Edw8and1Geo6/1/6'],
    ['a record naming no affecting item', 'uksi/1995/755', undefined],
  ])('leaves out %s', (_case, path, affecting) => {
    expect(effectMadeBy(madeBy(affecting), item(path))).toBe(false);
  });
});

/**
 * Welsh SIs carry UK SI numbers up to 2025; from 2026 they are numbered in their own
 * W.S.I. series, so uksi/2026/N and wsi/2026/N are two instruments (legislation.gov.uk's
 * `/changes/affecting/uksi/2026/2` lists none of the effects made by wsi/2026/2).
 */
describe('a UK SI number against the Welsh SI of that number', () => {
  const affecting = (item: string, provision: string): EffectRecord => ({
    effect_id: 'k',
    type: 'amended',
    outstanding: true,
    affected: { item: 'ukpga/1978/23', provisions: [] },
    affecting: {
      item,
      provisions: [
        { label: provision, uri: `https://www.legislation.gov.uk/id/${item}/${provision}` },
      ],
    },
    commencement_authority: [],
    savings: [],
    in_force: [],
  });
  const madeBy = (by: string, path: string) => {
    const parsed = parseItemInput(path, { allowPartial: true });
    if (!parsed) throw new Error(`unparsed ${path}`);
    return effectMadeBy(affecting(by, 'regulation/2'), parsed.item);
  };
  /** Every matcher, each way round: cites, encloses, made by (full, partial and type-only uksi paths). */
  const matches = (uksi: string, wsi: string) => [
    effectCites(affecting(wsi, 'regulation/2'), 'affecting', `${uksi}/regulation/2`),
    effectCites(affecting(uksi, 'regulation/2'), 'affecting', `${wsi}/regulation/2`),
    effectEncloses(affecting(wsi, 'part/1'), 'affecting', `${uksi}/part/1`),
    effectEncloses(affecting(uksi, 'part/1'), 'affecting', `${wsi}/part/1`),
    madeBy(wsi, uksi),
    madeBy(uksi, wsi),
    madeBy(wsi, uksi.split('/').slice(0, 2).join('/')),
    madeBy(wsi, 'uksi'),
  ];

  it.each([
    ['uksi/2021/57', 'wsi/2021/57'],
    ['uksi/2025/1371', 'wsi/2025/1371'],
  ])('matches %s with %s, one instrument in the shared series', (uksi, wsi) => {
    expect(matches(uksi, wsi)).toEqual(Array(8).fill(true));
  });

  it.each([
    ['uksi/2026/26', 'wsi/2026/26'],
    ['uksi/2026/2', 'wsi/2026/2'],
  ])('keeps %s and %s apart, two instruments in two series', (uksi, wsi) => {
    expect(matches(uksi, wsi)).toEqual(Array(8).fill(false));
  });

  it('still matches an NI Order in Council with the UK SI of its number after 2025', () => {
    expect(
      effectCites(affecting('nisi/2026/5', 'article/2'), 'affecting', 'uksi/2026/5/article/2'),
    ).toBe(true);
    expect(madeBy('nisi/2026/5', 'uksi/2026/5')).toBe(true);
  });
});

describe('sortOutstandingFirst', () => {
  const make = (id: string, outstanding: boolean, dates: (string | undefined)[]): EffectRecord => ({
    effect_id: id,
    type: 't',
    outstanding,
    affected: { provisions: [] },
    affecting: { provisions: [] },
    commencement_authority: [],
    savings: [],
    in_force: dates.map((date) => (date ? { date } : {})),
  });

  it('orders outstanding first, then by earliest in-force date, undated last', () => {
    const sorted = sortOutstandingFirst([
      make('done-early', false, ['2019-01-01']),
      make('open-undated', true, [undefined]),
      make('open-late', true, ['2026-09-30']),
      make('open-early', true, ['2027-01-01', '2020-01-01']),
    ]);
    expect(sorted.map((e) => e.effect_id)).toEqual([
      'open-early',
      'open-late',
      'open-undated',
      'done-early',
    ]);
  });

  it('does not mutate its input', () => {
    const input = [make('a', false, []), make('b', true, [])];
    sortOutstandingFirst(input);
    expect(input.map((e) => e.effect_id)).toEqual(['a', 'b']);
  });
});
