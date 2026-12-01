// src/engine/monthlyOverlayV1.js
//
// Monthly forecast (流月). Each month's pillar is read against the natal
// chart in layers:
//   1. Element fit — the top character (stem) and the bottom character
//      (branch) each count for half: Good +1 / Neutral 0 / Caution −1 per
//      character, averaged. The starting score. The branch (月令, the season)
//      is the month's element when one is named.
//   2. Ten God — the branch's main qi's Ten God for the Day Master sets the
//      month's theme, what to do, what to watch and the life area it touches.
//   3. Branch relations with the natal pillars (clash / combine / harm /
//      punishment / destruction), located by pillar.
//   4. Shen Sha stars switched on by the month branch.
//   5. Void (空亡) — month branch is one of the Day pillar's void branches.
//   6. Tai Sui and the current Luck Pillar — month branch clashing either.
// Score adjustments: Day clash −1, any other natal clash −0.5, Day combo
// +0.5, Noble People +0.5, Void −0.5. Layers 3–6 need `pillars`; without
// them the month falls back to element fit only.

import { calculateYearPillar, calculateMonthPillar } from "./pillars.js";
import {
  ELEMENTS,
  STEM_WEIGHT,
  BRANCH_MAIN_ELEMENT_WEIGHT,
  HIDDEN_STEM_WEIGHT,
  getBranchIndex,
  cycleMod,
} from "../data/baziConstants.js";
import { calculateTenGod } from "./tenGods.js";
import { findRelations, getVoidBranches } from "./rawChartDataV1.js";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const ELEMENT_FIT_SCORE = { Good: 1, Neutral: 0, Caution: -1 };

const TEN_GOD_MONTH = {
  Friend: {
    group: "Companion",
    theme: "Peers, teamwork and self-reliance",
    do: "network, team up with peers and work on shared goals",
    watch: "stubbornness, and having to split money or credit with others",
    area: "Career",
  },
  "Rob Wealth": {
    group: "Companion",
    theme: "Competition, bold moves and money going out",
    do: "compete, pitch and push for what you want",
    watch: "impulsive spending, lending money and rivals",
    area: "Wealth",
  },
  "Eating God": {
    group: "Output",
    theme: "Creativity and self-expression",
    do: "launch, present, publish and pitch ideas",
    watch: "over-indulgence and coasting",
    area: "Career",
  },
  "Hurting Officer": {
    group: "Output",
    theme: "Speaking up, innovation and breaking the mould",
    do: "innovate, perform and solve problems in new ways",
    watch: "clashes with bosses, careless words, and contract or legal issues",
    area: "Career",
  },
  "Direct Wealth": {
    group: "Wealth",
    theme: "Steady income and careful money management",
    do: "negotiate pay, budget, save and close steady deals",
    watch: "being too cautious or tight-fisted",
    area: "Wealth",
  },
  "Indirect Wealth": {
    group: "Wealth",
    theme: "Opportunities, deals and windfalls",
    do: "chase opportunities, sell, and expand your network",
    watch: "speculation and overspending",
    area: "Wealth",
  },
  "Direct Officer": {
    group: "Officer",
    theme: "Responsibility, recognition and structure",
    do: "go for promotion, sign formal agreements and deal with authorities",
    watch: "rigidity, and pressure to please everyone",
    area: "Career",
  },
  "Seven Killings": {
    group: "Officer",
    theme: "Pressure, competition and breakthroughs",
    do: "take on hard challenges and make decisive moves",
    watch: "stress, conflict, overwork and accidents",
    area: "Career",
  },
  "Direct Resource": {
    group: "Resource",
    theme: "Learning, support and mentors",
    do: "study, get certified, ask mentors for help, rest and recover",
    watch: "passivity and leaning too much on others",
    area: "Wellness",
  },
  "Indirect Resource": {
    group: "Resource",
    theme: "Insight, research and inner work",
    do: "research, plan and pursue specialist or spiritual study",
    watch: "overthinking, isolation and second-guessing",
    area: "Wellness",
  },
};

const PILLAR_INFO = {
  H: { name: "Hour", area: "children and side projects" },
  D: { name: "Day", area: "personal life and close relationships" },
  M: { name: "Month", area: "work and your role" },
  Y: { name: "Year", area: "family and older relatives" },
};

const STAR_NOTES = {
  peachBlossom: { icon: "🌸", label: "Peach Blossom", text: "romance and social charm are heightened" },
  noblePeople: { icon: "🙏", label: "Noble People", text: "help from others arrives, a good month to ask for favours" },
  skyHorse: { icon: "🐎", label: "Sky Horse", text: "travel, moving or a job change" },
  intelligenceStar: { icon: "🎓", label: "Intelligence Star", text: "good for exams, study and learning" },
  robberySha: { icon: "⚠️", label: "Robbery Sha", text: "watch for loss, theft and sudden setbacks" },
};

function scoreMonthPillarElements(monthPillar) {
  const scores = Object.fromEntries(ELEMENTS.map((element) => [element, 0]));

  scores[monthPillar.stem.element] += STEM_WEIGHT;
  scores[monthPillar.branch.element] += BRANCH_MAIN_ELEMENT_WEIGHT;

  monthPillar.branch.hiddenStems.forEach((hiddenStem) => {
    scores[hiddenStem.element] += HIDDEN_STEM_WEIGHT;
  });

  return scores;
}

function getElementFit(dominantElement, usefulGodV4) {
  const favourable = usefulGodV4?.favourableElements || [];
  const secondaryFavourable = usefulGodV4?.secondaryFavourableElements || [];
  const caution = usefulGodV4?.cautionElements || [];

  if (favourable.includes(dominantElement) || secondaryFavourable.includes(dominantElement)) {
    return "Good";
  }
  if (caution.includes(dominantElement)) {
    return "Caution";
  }
  return "Neutral";
}

function getRating(score) {
  if (score >= 1.5) return "Excellent";
  if (score >= 0.5) return "Good";
  if (score > -0.5) return "Mixed";
  if (score >= -1) return "Challenging";
  return "Difficult";
}


function isPartnerStar(group, gender) {
  const normalized = (gender || "").toLowerCase();
  return (normalized === "male" && group === "Wealth") || (normalized === "female" && group === "Officer");
}

const isClash = (a, b) => cycleMod(getBranchIndex(a) - getBranchIndex(b), 12) === 6;

function starBranchKeys(star) {
  if (star.branch?.key) return [star.branch.key, ...(star.dayBranch?.key ? [star.dayBranch.key] : [])];
  return (star.branches || []).map((branch) => branch.key);
}

function readRelations(monthPillar, natalEntries) {
  const relations = findRelations(monthPillar, natalEntries);
  const watch = [];
  const support = [];
  const clashedPillars = [];
  let scoreChange = 0;
  const animal = monthPillar.branch.animal;
  const natalAnimal = (tag) => natalEntries.find((entry) => entry.tag === tag)?.pillar.branch.animal;

  relations.forEach(({ type, with: tags }) => {
    tags.forEach((tag) => {
      const pillar = PILLAR_INFO[tag];
      const against = `your ${pillar.name} pillar (${natalAnimal(tag)})`;
      if (type === "Clashes") {
        clashedPillars.push(tag);
        watch.push(
          tag === "D"
            ? `${animal} clashes ${against}: upheaval in personal life and close relationships, so avoid big personal decisions`
            : `${animal} clashes ${against}: changes or friction around ${pillar.area}`
        );
      } else if (type === "EB Combo") {
        support.push(`${animal} combines with ${against}: cooperation and support around ${pillar.area}`);
      } else if (type === "Harms" || type === "Punishment" || type === "Destruction") {
        watch.push(`${animal} ${type === "Harms" ? "harms" : type === "Punishment" ? "punishes" : "breaks"} ${against}: minor friction around ${pillar.area}`);
      }
    });
  });

  if (clashedPillars.includes("D")) scoreChange -= 1;
  if (clashedPillars.some((tag) => tag !== "D")) scoreChange -= 0.5;
  const combinesDay = relations.some((item) => item.type === "EB Combo" && item.with.includes("D"));
  if (combinesDay) scoreChange += 0.5;

  return { watch, support, clashedPillars, combinesDay, scoreChange };
}

const FIT_TEXT = {
  Good: "brings an element you need",
  Neutral: "neither helps nor strains your chart",
  Caution: "strains your chart",
};
const FIT_TEXT_BOTH = {
  Good: "both bring elements you need",
  Neutral: "neither helps nor strains your chart",
  Caution: "both strain your chart",
};

// One line on the month's elements. When the top and bottom characters
// differ, both are named so the reader sees why the month is rated as it is.
function describeMonthElements({ chinese, stemElement, branchElement, stemRead, branchRead }) {
  if (stemElement === branchElement) return `${branchElement} month, which ${FIT_TEXT[branchRead]}.`;
  const [stemZh, branchZh] = [...chinese];
  if (stemRead === branchRead) {
    return `${stemElement} over ${branchElement} (${stemZh} on top, ${branchZh} below), and ${FIT_TEXT_BOTH[branchRead]}.`;
  }
  return `${stemElement} over ${branchElement}: the ${stemZh} ${stemElement} on top ${FIT_TEXT[stemRead]}, the ${branchZh} ${branchElement} below ${FIT_TEXT[branchRead]}.`;
}

function buildMonthNote({ chinese, branchAnimal, stemElement, dominantElement, rating, theme }) {
  const energy = stemElement === dominantElement ? dominantElement : `${stemElement} and ${dominantElement}`;
  const lead = `${chinese} (${branchAnimal}) brings ${energy} energy`;
  return theme ? `${lead}: ${theme.toLowerCase()}. Rated ${rating}.` : `${lead}. Rated ${rating}.`;
}

export function buildMonthlyOverlayV1({
  selectedYear,
  usefulGodV4,
  pillars = null,
  shenSha = null,
  gender = "",
  currentLuckBranchKey = null,
}) {
  // Mid-month day (15th) keeps every call safely inside that month's solar
  // boundary, away from Jie Qi cutover dates near the start of each month.

  const dayStemKey = pillars?.day?.stem?.key || null;
  const natalEntries = pillars
    ? Object.entries({ hour: "H", day: "D", month: "M", year: "Y" })
        .filter(([key]) => pillars[key])
        .map(([key, tag]) => ({ tag, key, pillar: pillars[key] }))
    : [];
  const voidBranches = pillars?.day ? getVoidBranches(pillars.day) : [];
  const stars = shenSha?.stars || [];

  // The Bazi year runs from 立春 (~4 Feb) to the next 立春, so the twelve
  // months are February of the selected year to January of the next. January
  // keeps the selected year's Tai Sui and is labelled with its own year.
  const months = MONTH_NAMES.map((_, index) => {
    const monthNumber = ((index + 1) % 12) + 1;
    const calendarYear = monthNumber === 1 ? selectedYear + 1 : selectedYear;
    const monthName = monthNumber === 1 ? `January ${calendarYear}` : MONTH_NAMES[monthNumber - 1];
    const monthYearPillar = calculateYearPillar({ year: calendarYear, month: monthNumber, day: 15 });
    const monthPillar = calculateMonthPillar(
      { month: monthNumber, day: 15 },
      monthYearPillar
    );

    const elementScores = scoreMonthPillarElements(monthPillar);
    // One rule for every month: stem and branch each count for half, and the
    // branch (月令) names the month's element and sets its Ten God theme.
    const stemElement = monthPillar.stem.element;
    const dominantElement = monthPillar.branch.element;
    const stemRead = getElementFit(stemElement, usefulGodV4);
    const branchRead = getElementFit(dominantElement, usefulGodV4);
    const elementFitScore = (ELEMENT_FIT_SCORE[stemRead] + ELEMENT_FIT_SCORE[branchRead]) / 2;
    const read = elementFitScore > 0 ? "Good" : elementFitScore < 0 ? "Caution" : "Neutral";
    const branchKey = monthPillar.branch.key;
    const branchAnimal = monthPillar.branch.animal;
    const chinese = `${monthPillar.stem.zh}${monthPillar.branch.zh}`;

    let score = elementFitScore;

    // Ten God layer
    let tenGod = null;
    let guidance = null;
    let focusAreas = [];
    let activatesPartnerStar = false;
    if (dayStemKey) {
      const primary = calculateTenGod(dayStemKey, monthPillar.branch.hiddenStems[0].key);
      tenGod = {
        primary,
        stem: calculateTenGod(dayStemKey, monthPillar.stem.key),
        branch: calculateTenGod(dayStemKey, monthPillar.branch.hiddenStems[0].key),
      };
      guidance = TEN_GOD_MONTH[primary];
      focusAreas = [guidance.area];
      activatesPartnerStar = isPartnerStar(guidance.group, gender);
      if (activatesPartnerStar) focusAreas.push("Relationships");
    }

    // Relations layer
    const relationRead = natalEntries.length
      ? readRelations(monthPillar, natalEntries)
      : { watch: [], support: [], clashedPillars: [], combinesDay: false, scoreChange: 0 };
    score += relationRead.scoreChange;
    if (relationRead.clashedPillars.includes("D") && !focusAreas.includes("Relationships")) {
      focusAreas.push("Relationships");
    }

    // Shen Sha layer
    const activeStars = stars
      .filter((star) => STAR_NOTES[star.key] && starBranchKeys(star).includes(branchKey))
      .map((star) => ({ key: star.key, ...STAR_NOTES[star.key] }));
    const hasNoblePeople = activeStars.some((star) => star.key === "noblePeople");
    if (hasNoblePeople) score += 0.5;

    // Helpful people arriving (Noble People) in a month that also combines
    // the Day branch is a month to act, not to rest: it leads on Career and
    // Relationships whatever the Ten God theme says.
    let doText = guidance?.do || null;
    if (hasNoblePeople && relationRead.combinesDay) {
      focusAreas = ["Career", "Relationships"];
      doText = "ask for sponsorship, meet decision-makers, have the important relationship conversation";
    }

    // Void layer
    const isVoid = voidBranches.includes(branchKey);
    if (isVoid) score -= 0.5;

    const watch = [...relationRead.watch];
    if (isVoid) watch.push(`${branchAnimal} is a void (空亡) branch for you: plans may lose steam or fall through`);
    if (isClash(branchKey, monthYearPillar.branch.key)) {
      watch.push(`${branchAnimal} clashes the year's Tai Sui (${monthYearPillar.branch.animal}): a more turbulent month in general`);
    }
    if (currentLuckBranchKey && isClash(branchKey, currentLuckBranchKey)) {
      watch.push(`${branchAnimal} clashes your current 10-year Luck Pillar: expect a short shake-up of the decade's theme`);
    }

    const rating = getRating(score);

    return {
      month: monthNumber,
      monthName,
      year: calendarYear,
      chinese,
      stemName: monthPillar.stem.label,
      branchKey,
      branchAnimal,
      elementScores,
      dominantElement,
      stemElement,
      stemRead,
      branchRead,
      read,
      elementText: describeMonthElements({ chinese, stemElement, branchElement: dominantElement, stemRead, branchRead }),
      score,
      rating,
      tenGod,
      tenGodGroup: guidance?.group || null,
      theme: guidance?.theme || null,
      doText,
      watchText: guidance?.watch || null,
      focusAreas,
      activatesPartnerStar,
      support: relationRead.support,
      watch,
      clashedPillars: relationRead.clashedPillars,
      combinesDay: relationRead.combinesDay,
      stars: activeStars,
      isVoid,
      note: buildMonthNote({ chinese, branchAnimal, stemElement, dominantElement, rating, theme: guidance?.theme }),
    };
  });

  return {
    version: "monthly-overlay-v2",
    selectedYear,
    months,
  };
}

export default buildMonthlyOverlayV1;
