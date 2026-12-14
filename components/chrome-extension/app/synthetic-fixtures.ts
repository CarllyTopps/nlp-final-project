import type { CommentRecord } from '../../facebook-collector/src/contracts.ts';
import type { Run } from './protocol.ts';
import type {
  CommentClassification,
  DiscoveredTopic,
  TopicAvailability,
} from './analysis-contract.ts';

export interface SyntheticFixtureSpec {
  id: string;
  title: string;
  subtitle: string;
  stateTag: string;
  run: Run;
  predetermined:
    | {
        mode: 'complete';
        supportsConfidence: boolean;
        classifications: CommentClassification[];
        topics: {
          status: TopicAvailability;
          reason?: string;
          overlappingAssignments: boolean;
          items: DiscoveredTopic[];
          unassignedCommentRefs: string[];
        };
      }
    | {
        mode: 'failed';
        code: string;
        message: string;
      }
    | {
        mode: 'unavailable';
        reason: string;
      };
}

function makeDemoRun(
  id: string,
  postUrl: string,
  surface: Run['target']['surface'],
  comments: CommentRecord[],
  opts: {
    includeReplies: boolean;
    status: 'complete' | 'partial';
    elapsedMs: number;
    actions: number;
    skippedCandidates?: number;
    duplicatesSuppressed?: number;
    issues: { code: string; message: string }[];
  },
): Run {
  const replies = comments.filter(c => c.kind === 'reply').length;
  const topLevel = comments.length - replies;
  return {
    id: `demo-${id}`,
    target: { surface, id: id.replace(/\W/g, ''), url: postUrl },
    options: {
      includeReplies: opts.includeReplies,
      observationMs: 300_000,
      maxActions: 500,
      maxRecords: 2000,
    },
    foreground: false,
    automatic: true,
    tabId: -1,
    stage: 'finished',
    started: 0,
    deadline: 300_000,
    firstMs: 2400,
    elapsedMs: opts.elapsedMs,
    collected: comments.length,
    actions: opts.actions,
    result: {
      schemaVersion: 1,
      postRef: postUrl,
      surface,
      scope: { includeReplies: opts.includeReplies },
      status: opts.status,
      comments,
      coverage: {
        collected: comments.length,
        reportedEligibleTotal: null,
        duplicatesSuppressed: opts.duplicatesSuppressed ?? 0,
        skippedCandidates: opts.skippedCandidates ?? 0,
        topLevel: { state: opts.status === 'complete' ? 'complete' : 'incomplete', collected: topLevel },
        replies: {
          state: opts.includeReplies ? (opts.status === 'complete' ? 'complete' : 'unknown') : 'excluded',
          collected: replies,
        },
      },
      issues: opts.issues,
    },
  };
}

const infraComments: CommentRecord[] = [
  {
    commentRef: 'c1',
    parentRef: null,
    kind: 'top_level',
    text: [
      'Magandang araw po! Paki-declog po sana ang drainage canal sa kahabaan ng Mabini Street bago mag-tag-ulan.',
      'Kapag malakas ang ulan ay agad pong bumabaha hanggang tuhod at nahihirapan ang mga estudyante at senior citizens.',
      'Sana po maisama rin ang regular na paghakot ng buhangin sa catch basin malapit sa public market.',
      'Maraming salamat po sa inyong agarang aksyon at paglilingkod sa aming barangay.',
      'Update po sana kung kailan nakaiskedyul ang engineering team. 🙏🏽',
    ].join('\n'),
  },
  {
    commentRef: 'c2',
    parentRef: 'c1',
    kind: 'reply',
    text: 'Totoo po ito, sana malagyan din ng mas malaking grill cover yung canal sa kanto para hindi mabarahan ng basura.',
  },
  {
    commentRef: 'c3',
    parentRef: null,
    kind: 'top_level',
    text: 'Please repair the broken solar streetlights along San Roque Elementary School zone; it gets pitch dark by 6 PM.',
  },
  {
    commentRef: 'c4',
    parentRef: null,
    kind: 'top_level',
    text: 'Grabe na naman ang traffic kaninang umaga, nakakainis talaga araw-araw na lang ganito.',
  },
  {
    commentRef: 'c5',
    parentRef: null,
    kind: 'top_level',
    text: 'Paki-repaint naman po ang faded pedestrian lane at maglagay ng visible slow-down signage sa tapat ng hospital.',
  },
  {
    commentRef: 'c6',
    parentRef: null,
    kind: 'top_level',
    text: 'Anong oras po open ang City Engineering Office sa Sabado? Kailangan po bang may appointment?',
  },
  {
    commentRef: 'c7',
    parentRef: null,
    kind: 'top_level',
    text: 'Suggest ko po na mag-designate ng malinaw na jeepney at bus loading bay signage sa Rizal Avenue intersection para hindi nagkukumpulan sa gitna ng kalsada.',
  },
  {
    commentRef: 'c8',
    parentRef: 'c7',
    kind: 'reply',
    text: 'Agree po! At sana may traffic enforcer na nakabantay tuwing rush hour ng 7 AM to 9 AM.',
  },
  {
    commentRef: 'c9',
    parentRef: null,
    kind: 'top_level',
    text: '👏👏🇵🇭',
  },
  {
    commentRef: 'c10',
    parentRef: null,
    kind: 'top_level',
    text: 'Could the DPWH district office inspect and clear the clogged storm drain beside Zone 3 covered court? Water pools there for two days after every rain.',
  },
  {
    commentRef: 'c11',
    parentRef: null,
    kind: 'top_level',
    text: 'Salamat po sa pag-post ng advisory, malaking tulong po ito sa mga motorista.',
  },
  {
    commentRef: 'c12',
    parentRef: null,
    kind: 'top_level',
    text: 'Paki-ayos po yung pundidong ilaw sa footbridge malapit sa terminal, delikado po sa mga night-shift commuters.',
  },
  {
    commentRef: 'c13',
    parentRef: null,
    kind: 'top_level',
    text: 'Sana maglagay din po ng proper wheelchair ramp sa bagong sidewalk ng Barangay Hall para accessible sa PWDs at mga naka-stroller.',
  },
  {
    commentRef: 'c14',
    parentRef: null,
    kind: 'top_level',
    text: 'Please install clear directional signs and reflectorized bollards near the temporary bridge detour so night drivers do not miss the turn.',
  },
  {
    commentRef: 'c15',
    parentRef: null,
    kind: 'top_level',
    text: 'Sana po malinis din ang imburnal sa Purok 5 kasi umaapaw agad kapag bumubuhos ang ulan.',
  },
  {
    commentRef: 'c16',
    parentRef: null,
    kind: 'top_level',
    text: 'Tagal na niyan sinasabi pero parang wala namang nangyayari sa lugar namin.',
  },
  {
    commentRef: 'c17',
    parentRef: 'c3',
    kind: 'reply',
    text: 'Yes po, madilim nga talaga doon tuwing gabi.',
  },
  {
    commentRef: 'c18',
    parentRef: null,
    kind: 'reply',
    text: 'Salamat po sa update!',
  },
];

const zeroActionableComments: CommentRecord[] = [
  { commentRef: 'c1', parentRef: null, kind: 'top_level', text: 'Happy Independence Day po sa lahat ng kawani ng lungsod! 🇵🇭' },
  { commentRef: 'c2', parentRef: null, kind: 'top_level', text: 'Congratulations po sa magandang programa!' },
  { commentRef: 'c3', parentRef: null, kind: 'top_level', text: '❤️❤️🎉' },
  { commentRef: 'c4', parentRef: null, kind: 'top_level', text: 'May pasok po ba ang city hall bukas o holiday din po?' },
  { commentRef: 'c5', parentRef: null, kind: 'top_level', text: 'Proud to be from this municipality! Keep up the good work.' },
  { commentRef: 'c6', parentRef: null, kind: 'top_level', text: 'Sayang hindi kami nakaabot sa flag ceremony kanina.' },
];

const insufficientTopicComments: CommentRecord[] = [
  { commentRef: 'c1', parentRef: null, kind: 'top_level', text: 'Paki-post po sana ang weekly garbage truck schedule para sa Purok 2 at 3.' },
  { commentRef: 'c2', parentRef: null, kind: 'top_level', text: 'Please trim the overgrown tree branches touching the electrical wire on Acacia St.' },
  { commentRef: 'c3', parentRef: null, kind: 'top_level', text: 'Noted po, salamat sa abiso!' },
  { commentRef: 'c4', parentRef: null, kind: 'top_level', text: '👍👍' },
  { commentRef: 'c5', parentRef: null, kind: 'top_level', text: 'Saan po pwedeng kumuha ng barangay clearance?' },
  { commentRef: 'c6', parentRef: null, kind: 'top_level', text: 'Ang init ng panahon ngayong linggo.' },
  { commentRef: 'c7', parentRef: null, kind: 'top_level', text: 'Thank you barangay council for the announcement.' },
];

const topicFailureComments: CommentRecord[] = [
  { commentRef: 'c1', parentRef: null, kind: 'top_level', text: 'Sana po magdagdag ng morning vaccination slots para sa senior citizens sa Barangay 6.' },
  { commentRef: 'c2', parentRef: null, kind: 'top_level', text: 'Please add shaded benches outside the municipal health center waiting area.' },
  { commentRef: 'c3', parentRef: null, kind: 'top_level', text: 'Paki-update po ang online queue tracker para alam ng pasyente kung anong number na.' },
  { commentRef: 'c4', parentRef: null, kind: 'top_level', text: 'Could you assign a dedicated priority lane for pregnant mothers during clinic hours?' },
  { commentRef: 'c5', parentRef: null, kind: 'top_level', text: 'Maganda po kung may weekend blood pressure checkup sa covered court.' },
  { commentRef: 'c6', parentRef: null, kind: 'top_level', text: 'Please post the list of available maintenance medicines every Monday morning.' },
  { commentRef: 'c7', parentRef: null, kind: 'top_level', text: 'Salamat po sa mababait na nurses!' },
  { commentRef: 'c8', parentRef: null, kind: 'top_level', text: 'Anong requirements po para sa free checkup?' },
  { commentRef: 'c9', parentRef: null, kind: 'top_level', text: '🙏💚' },
];

const classificationFailureComments: CommentRecord[] = [
  { commentRef: 'c1', parentRef: null, kind: 'top_level', text: 'Paki-announce po nang mas maaga kung kailan babalik ang tubig sa Barangay 1.' },
  { commentRef: 'c2', parentRef: null, kind: 'top_level', text: 'Please send a water tanker to Zone 4 before 5 PM today.' },
  { commentRef: 'c3', parentRef: null, kind: 'top_level', text: 'Wala pa rin pong tubig hanggang ngayon.' },
  { commentRef: 'c4', parentRef: null, kind: 'top_level', text: 'Sana po may hotline number na sumasagot agad.' },
  { commentRef: 'c5', parentRef: null, kind: 'top_level', text: 'Kasama po ba ang Phase 2 sa water interruption?' },
  { commentRef: 'c6', parentRef: null, kind: 'top_level', text: '😢💧' },
];

const unavailableComments: CommentRecord[] = [
  { commentRef: 'c1', parentRef: null, kind: 'top_level', text: 'Paki-repair po ang lubak sa harap ng palengke.' },
  { commentRef: 'c2', parentRef: null, kind: 'top_level', text: 'Please repaint the crosswalk near the high school gate.' },
  { commentRef: 'c3', parentRef: null, kind: 'top_level', text: 'Salamat po sa mabilis na tugon!' },
  { commentRef: 'c4', parentRef: null, kind: 'top_level', text: 'Anong petsa po matatapos ang road reblocking?' },
];

export const syntheticFixtures: readonly SyntheticFixtureSpec[] = [
  {
    id: 'infra-complete',
    title: 'Road & Drainage Advisory',
    subtitle: 'Partial collection · 18 comments (14 top-level, 4 replies) · 3 topics + 1 unassigned',
    stateTag: 'Full analysis',
    run: makeDemoRun(
      'infra-complete',
      'https://www.facebook.com/synthetic.lgu.demo/posts/1001',
      'regular',
      infraComments,
      {
        includeReplies: true,
        status: 'partial',
        elapsedMs: 18_420,
        actions: 7,
        skippedCandidates: 2,
        duplicatesSuppressed: 1,
        issues: [
          { code: 'collection_stalled', message: 'Stopped after no new eligible comments or loading controls appeared.' },
          { code: 'unsupported_media', message: 'Media-only candidates were excluded from the text batch.' },
        ],
      },
    ),
    predetermined: {
      mode: 'complete',
      supportsConfidence: true,
      classifications: [
        { commentRef: 'c1', label: 'actionable', confidence: 0.96 },
        { commentRef: 'c2', label: 'actionable', confidence: 0.89 },
        { commentRef: 'c3', label: 'actionable', confidence: 0.94 },
        { commentRef: 'c4', label: 'other', confidence: 0.84 },
        { commentRef: 'c5', label: 'actionable', confidence: 0.93 },
        { commentRef: 'c6', label: 'other', confidence: 0.91 },
        { commentRef: 'c7', label: 'actionable', confidence: 0.92 },
        { commentRef: 'c8', label: 'actionable', confidence: 0.87 },
        { commentRef: 'c9', label: 'other', confidence: 0.98 },
        { commentRef: 'c10', label: 'actionable', confidence: 0.95 },
        { commentRef: 'c11', label: 'other', confidence: 0.95 },
        { commentRef: 'c12', label: 'actionable', confidence: 0.91 },
        { commentRef: 'c13', label: 'actionable', confidence: 0.9 },
        { commentRef: 'c14', label: 'actionable', confidence: 0.88 },
        { commentRef: 'c15', label: 'actionable', confidence: 0.93 },
        { commentRef: 'c16', label: 'other', confidence: 0.86 },
        { commentRef: 'c17', label: 'other', confidence: 0.82 },
        { commentRef: 'c18', label: 'other', confidence: 0.97 },
      ],
      topics: {
        status: 'available',
        overlappingAssignments: false,
        items: [
          {
            topicId: 't-drainage',
            label: 'Drainage & flood mitigation',
            keywords: ['drainage', 'declog', 'baha', 'storm drain', 'imburnal'],
            commentRefs: ['c1', 'c2', 'c10', 'c15'],
          },
          {
            topicId: 't-lighting',
            label: 'Street lighting & pedestrian safety',
            keywords: ['streetlight', 'pedestrian lane', 'footbridge', 'school zone'],
            commentRefs: ['c3', 'c5', 'c12'],
          },
          {
            topicId: 't-transport',
            label: 'Transit loading & road signage',
            keywords: ['loading bay', 'signage', 'detour', 'traffic enforcer'],
            commentRefs: ['c7', 'c8', 'c14'],
          },
        ],
        unassignedCommentRefs: ['c13'],
      },
    },
  },
  {
    id: 'zero-actionable',
    title: 'Holiday Greeting Post',
    subtitle: '6 comments · 0 actionable suggestions · topics skipped',
    stateTag: 'Zero actionable',
    run: makeDemoRun(
      'zero-actionable',
      'https://www.facebook.com/synthetic.lgu.demo/posts/1002',
      'photo',
      zeroActionableComments,
      {
        includeReplies: false,
        status: 'partial',
        elapsedMs: 9_850,
        actions: 1,
        issues: [{ code: 'collection_stalled', message: 'Stopped after no new eligible comments or loading controls appeared.' }],
      },
    ),
    predetermined: {
      mode: 'complete',
      supportsConfidence: true,
      classifications: [
        { commentRef: 'c1', label: 'other', confidence: 0.97 },
        { commentRef: 'c2', label: 'other', confidence: 0.95 },
        { commentRef: 'c3', label: 'other', confidence: 0.99 },
        { commentRef: 'c4', label: 'other', confidence: 0.88 },
        { commentRef: 'c5', label: 'other', confidence: 0.96 },
        { commentRef: 'c6', label: 'other', confidence: 0.91 },
      ],
      topics: {
        status: 'insufficient_input',
        reason: 'No actionable suggestions were detected in the analyzed comments, so topic modeling was skipped.',
        overlappingAssignments: false,
        items: [],
        unassignedCommentRefs: [],
      },
    },
  },
  {
    id: 'insufficient-topics',
    title: 'Small Barangay Notice',
    subtitle: '7 comments · 2 actionable suggestions · too few for topics',
    stateTag: 'Insufficient topics',
    run: makeDemoRun(
      'insufficient-topics',
      'https://www.facebook.com/synthetic.lgu.demo/posts/1003',
      'regular',
      insufficientTopicComments,
      {
        includeReplies: false,
        status: 'partial',
        elapsedMs: 11_120,
        actions: 1,
        issues: [{ code: 'collection_stalled', message: 'Stopped after no new eligible comments or loading controls appeared.' }],
      },
    ),
    predetermined: {
      mode: 'complete',
      supportsConfidence: false,
      classifications: [
        { commentRef: 'c1', label: 'actionable' },
        { commentRef: 'c2', label: 'actionable' },
        { commentRef: 'c3', label: 'other' },
        { commentRef: 'c4', label: 'other' },
        { commentRef: 'c5', label: 'other' },
        { commentRef: 'c6', label: 'other' },
        { commentRef: 'c7', label: 'other' },
      ],
      topics: {
        status: 'insufficient_input',
        reason: 'Only 2 actionable suggestions were detected; too few distinct suggestions to form coherent topic groups.',
        overlappingAssignments: false,
        items: [],
        unassignedCommentRefs: ['c1', 'c2'],
      },
    },
  },
  {
    id: 'topic-failure',
    title: 'Health Center Advisory',
    subtitle: '9 comments · 6 actionable classified · topic modeling failed',
    stateTag: 'Topic failure',
    run: makeDemoRun(
      'topic-failure',
      'https://www.facebook.com/synthetic.lgu.demo/posts/1004',
      'regular',
      topicFailureComments,
      {
        includeReplies: false,
        status: 'partial',
        elapsedMs: 12_300,
        actions: 2,
        issues: [{ code: 'collection_stalled', message: 'Stopped after no new eligible comments or loading controls appeared.' }],
      },
    ),
    predetermined: {
      mode: 'complete',
      supportsConfidence: true,
      classifications: [
        { commentRef: 'c1', label: 'actionable', confidence: 0.93 },
        { commentRef: 'c2', label: 'actionable', confidence: 0.91 },
        { commentRef: 'c3', label: 'actionable', confidence: 0.89 },
        { commentRef: 'c4', label: 'actionable', confidence: 0.94 },
        { commentRef: 'c5', label: 'actionable', confidence: 0.88 },
        { commentRef: 'c6', label: 'actionable', confidence: 0.9 },
        { commentRef: 'c7', label: 'other', confidence: 0.96 },
        { commentRef: 'c8', label: 'other', confidence: 0.87 },
        { commentRef: 'c9', label: 'other', confidence: 0.99 },
      ],
      topics: {
        status: 'failed',
        reason: 'Topic modeling failed to complete for this batch. Individual comment classifications remain available.',
        overlappingAssignments: false,
        items: [],
        unassignedCommentRefs: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
      },
    },
  },
  {
    id: 'classification-failure',
    title: 'Water Interruption Notice',
    subtitle: '6 collected comments · classification provider failed',
    stateTag: 'Classification failure',
    run: makeDemoRun(
      'classification-failure',
      'https://www.facebook.com/synthetic.lgu.demo/posts/1005',
      'regular',
      classificationFailureComments,
      {
        includeReplies: false,
        status: 'partial',
        elapsedMs: 10_400,
        actions: 1,
        issues: [{ code: 'collection_stalled', message: 'Stopped after no new eligible comments or loading controls appeared.' }],
      },
    ),
    predetermined: {
      mode: 'failed',
      code: 'classification_failed',
      message: 'The analysis provider could not classify this batch. Collected comments remain browsable and no classification counts are reported.',
    },
  },
  {
    id: 'nlp-unavailable',
    title: 'Road Reblocking Notice',
    subtitle: '4 collected comments · NLP engine unavailable state',
    stateTag: 'NLP unavailable',
    run: makeDemoRun(
      'nlp-unavailable',
      'https://www.facebook.com/synthetic.lgu.demo/posts/1006',
      'regular',
      unavailableComments,
      {
        includeReplies: false,
        status: 'partial',
        elapsedMs: 8_910,
        actions: 1,
        issues: [{ code: 'collection_stalled', message: 'Stopped after no new eligible comments or loading controls appeared.' }],
      },
    ),
    predetermined: {
      mode: 'unavailable',
      reason: 'No approved NLP model is connected. Collected comments remain available for manual review.',
    },
  },
];

export function getSyntheticFixture(id: string): SyntheticFixtureSpec | undefined {
  return syntheticFixtures.find(item => item.id === id);
}
