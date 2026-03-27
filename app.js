const NEWS_URL =
  "https://hn.algolia.com/api/v1/search_by_date?tags=story&query=artificial%20intelligence";
const REPOS_URL =
  "https://api.github.com/search/repositories?q=topic:artificial-intelligence+archived:false+fork:false+stars:%3E200&sort=updated&order=desc&per_page=8";
const REFRESH_INTERVAL = 15 * 60 * 1000;
const CACHE_KEY = "ai-frontier-atlas-cache-v1";

const BANNED_TERMS = [
  "bypass",
  "deepfake",
  "spoof",
  "fraud",
  "smuggle",
  "theft",
  "crypto without permission",
  "identity-theft"
];

const STOP_WORDS = new Set([
  "about", "after", "agent", "agents", "artificial", "atlas", "build", "code",
  "data", "for", "from", "have", "into", "latest", "learning", "machine",
  "more", "news", "open", "opens", "repo", "repos", "story", "system", "that",
  "the", "their", "these", "this", "with", "using", "your", "models", "model",
  "intelligence", "technology", "technologies"
]);

const elements = {
  refreshButton: document.getElementById("refreshButton"),
  syncPill: document.getElementById("syncPill"),
  cacheLabel: document.getElementById("cacheLabel"),
  statStories: document.getElementById("statStories"),
  statRepos: document.getElementById("statRepos"),
  statToday: document.getElementById("statToday"),
  statSync: document.getElementById("statSync"),
  syncText: document.getElementById("syncText"),
  newsMeta: document.getElementById("newsMeta"),
  repoMeta: document.getElementById("repoMeta"),
  newsFeed: document.getElementById("newsFeed"),
  repoFeed: document.getElementById("repoFeed"),
  keywordCloud: document.getElementById("keywordCloud"),
  insightBoard: document.getElementById("insightBoard")
};

function textContainsBannedTerm(input) {
  const value = String(input || "").toLowerCase();
  return BANNED_TERMS.some((term) => value.includes(term));
}

function formatCompactNumber(value) {
  return new Intl.NumberFormat("hu-HU", {
    notation: "compact",
    maximumFractionDigits: 1
  }).format(value);
}

function formatClock(isoString) {
  return new Intl.DateTimeFormat("hu-HU", {
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(isoString));
}

function timeAgo(isoString) {
  const now = Date.now();
  const diffMs = new Date(isoString).getTime() - now;
  const diffMinutes = Math.round(diffMs / 60000);
  const formatter = new Intl.RelativeTimeFormat("hu", { numeric: "auto" });

  if (Math.abs(diffMinutes) < 60) {
    return formatter.format(diffMinutes, "minute");
  }

  const diffHours = Math.round(diffMinutes / 60);
  if (Math.abs(diffHours) < 24) {
    return formatter.format(diffHours, "hour");
  }

  const diffDays = Math.round(diffHours / 24);
  return formatter.format(diffDays, "day");
}

function hostnameFromUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch (error) {
    return "ismeretlen forrás";
  }
}

function createInfoMarkup(label) {
  return `<div class="feed-empty">${label}</div>`;
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12000);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    return await response.json();
  } finally {
    clearTimeout(timeoutId);
  }
}

function extractNews(payload) {
  const seen = new Set();

  return (payload.hits || [])
    .filter((item) => item.title && item.url)
    .filter((item) => !textContainsBannedTerm(`${item.title} ${item.url}`))
    .filter((item) => {
      if (seen.has(item.url)) {
        return false;
      }

      seen.add(item.url);
      return true;
    })
    .slice(0, 7)
    .map((item) => ({
      title: item.title,
      url: item.url,
      source: hostnameFromUrl(item.url),
      points: item.points || 0,
      comments: item.num_comments || 0,
      createdAt: item.created_at
    }));
}

function extractRepos(payload) {
  return (payload.items || [])
    .filter((item) => item.full_name && item.html_url)
    .filter((item) => !textContainsBannedTerm(`${item.full_name} ${item.description || ""}`))
    .slice(0, 6)
    .map((item) => ({
      name: item.full_name,
      url: item.html_url,
      description: item.description || "Nincs leírás.",
      language: item.language || "Többféle",
      stars: item.stargazers_count || 0,
      updatedAt: item.updated_at,
      topics: item.topics || []
    }));
}

function normalizeKeyword(word) {
  const map = {
    llm: "LLM",
    nlp: "NLP",
    ai: "AI",
    openai: "OpenAI",
    typescript: "TypeScript",
    python: "Python",
    react: "React",
    agentic: "Agentic AI",
    multimodal: "Multimodal",
    benchmark: "Benchmark",
    agents: "Agents"
  };

  return map[word] || word.charAt(0).toUpperCase() + word.slice(1);
}

function deriveKeywords(news, repos) {
  const counts = new Map();

  repos.forEach((repo) => {
    repo.topics.forEach((topic) => {
      const cleaned = topic.toLowerCase().replace(/[^a-z0-9-]/g, "");
      if (!cleaned || STOP_WORDS.has(cleaned)) {
        return;
      }

      const normalized = cleaned.replace(/large-language-models/g, "llm");
      counts.set(normalized, (counts.get(normalized) || 0) + 4);
    });

    const language = repo.language.toLowerCase();
    counts.set(language, (counts.get(language) || 0) + 2);
  });

  news.forEach((story) => {
    story.title
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter((token) => token.length > 2 && !STOP_WORDS.has(token))
      .forEach((token) => {
        counts.set(token, (counts.get(token) || 0) + 1);
      });
  });

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([label, weight], index) => ({
      label: normalizeKeyword(label),
      rank: index < 3 || weight > 5 ? "high" : "normal"
    }));
}

function countRecentItems(news, repos) {
  const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const recentNews = news.filter((item) => new Date(item.createdAt).getTime() >= oneDayAgo).length;
  const recentRepos = repos.filter((item) => new Date(item.updatedAt).getTime() >= oneDayAgo).length;

  return recentNews + recentRepos;
}

function buildInsights(snapshot) {
  const topStory = snapshot.news[0];
  const topRepo = snapshot.repos[0];
  const storyPoints = snapshot.news.reduce((sum, item) => sum + item.points, 0);
  const repoStars = snapshot.repos.reduce((sum, item) => sum + item.stars, 0);

  return [
    {
      label: "Top headline",
      value: topStory ? topStory.title : "Nincs elérhető főcím"
    },
    {
      label: "Legaktívabb repó",
      value: topRepo ? `${topRepo.name} - ${formatCompactNumber(topRepo.stars)} csillag` : "Nincs repóadat"
    },
    {
      label: "Közösségi pulzus",
      value: `${formatCompactNumber(storyPoints)} HN pont + ${formatCompactNumber(repoStars)} GitHub csillag`
    }
  ];
}

function renderNews(news) {
  if (!news.length) {
    elements.newsFeed.innerHTML = createInfoMarkup("Most nem sikerült AI- és tech híreket betölteni.");
    return;
  }

  elements.newsFeed.innerHTML = news
    .map(
      (story) => `
        <article class="feed-card">
          <h4>${story.title}</h4>
          <p>${story.source} forrásból, ${timeAgo(story.createdAt)} publikált történet.</p>
          <div class="feed-meta">
            <span>${story.points} pont</span>
            <span>${story.comments} komment</span>
            <span>${formatClock(story.createdAt)}</span>
          </div>
          <a class="feed-link" href="${story.url}" target="_blank" rel="noreferrer">Megnyitás</a>
        </article>
      `
    )
    .join("");
}

function renderRepos(repos) {
  if (!repos.length) {
    elements.repoFeed.innerHTML = createInfoMarkup("Most nem sikerült aktív AI repókat betölteni.");
    return;
  }

  elements.repoFeed.innerHTML = repos
    .map(
      (repo) => `
        <article class="feed-card">
          <h4>${repo.name}</h4>
          <p>${repo.description}</p>
          <div class="feed-meta">
            <span>${repo.language}</span>
            <span>${formatCompactNumber(repo.stars)} csillag</span>
            <span>frissítve ${timeAgo(repo.updatedAt)}</span>
          </div>
          <a class="feed-link" href="${repo.url}" target="_blank" rel="noreferrer">Repó megnyitása</a>
        </article>
      `
    )
    .join("");
}

function renderKeywords(keywords) {
  if (!keywords.length) {
    elements.keywordCloud.innerHTML = '<span class="chip">AI</span>';
    return;
  }

  elements.keywordCloud.innerHTML = keywords
    .map(
      (item) => `
        <span class="chip" data-rank="${item.rank}">${item.label}</span>
      `
    )
    .join("");
}

function renderInsights(cards) {
  elements.insightBoard.innerHTML = cards
    .map(
      (card) => `
        <article class="insight-card">
          <span class="insight-label">${card.label}</span>
          <strong>${card.value}</strong>
        </article>
      `
    )
    .join("");
}

function updateSummary(snapshot, fromCache = false) {
  const recentCount = countRecentItems(snapshot.news, snapshot.repos);
  const syncText = fromCache
    ? `Cache-ből megjelenített adatok. Utolsó sikeres szinkron: ${timeAgo(snapshot.syncedAt)}.`
    : `Élőben frissített adatok. Utolsó sikeres szinkron: ${timeAgo(snapshot.syncedAt)}.`;

  elements.statStories.textContent = String(snapshot.news.length);
  elements.statRepos.textContent = String(snapshot.repos.length);
  elements.statToday.textContent = String(recentCount);
  elements.statSync.textContent = formatClock(snapshot.syncedAt);
  elements.newsMeta.textContent = `${snapshot.news.length} cikk`;
  elements.repoMeta.textContent = `${snapshot.repos.length} projekt`;
  elements.syncText.textContent = syncText;
  elements.syncPill.textContent = fromCache ? "Cache alapján megjelenítve" : "Élőben frissítve";
  elements.cacheLabel.textContent = fromCache ? "Cache aktív" : "Élő adat aktív";
}

function renderSnapshot(snapshot, fromCache = false) {
  renderNews(snapshot.news);
  renderRepos(snapshot.repos);
  renderKeywords(deriveKeywords(snapshot.news, snapshot.repos));
  renderInsights(buildInsights(snapshot));
  updateSummary(snapshot, fromCache);
}

function setLoadingState(message) {
  elements.syncPill.textContent = message;
  elements.syncText.textContent = "Kapcsolódás a külső forrásokhoz a friss AI- és tech adatokért.";
  elements.newsMeta.textContent = "Szinkron...";
  elements.repoMeta.textContent = "Szinkron...";
}

function saveSnapshot(snapshot) {
  localStorage.setItem(CACHE_KEY, JSON.stringify(snapshot));
}

function loadSnapshotFromCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (error) {
    return null;
  }
}

async function refreshFeeds(manual = false) {
  setLoadingState(manual ? "Kézi frissítés folyamatban" : "Frissítés folyamatban");

  try {
    const [newsPayload, repoPayload] = await Promise.all([
      fetchJson(NEWS_URL),
      fetchJson(REPOS_URL, {
        headers: {
          "User-Agent": "AI-Frontier-Atlas"
        }
      })
    ]);

    const snapshot = {
      news: extractNews(newsPayload),
      repos: extractRepos(repoPayload),
      syncedAt: new Date().toISOString()
    };

    renderSnapshot(snapshot, false);
    saveSnapshot(snapshot);
  } catch (error) {
    const cached = loadSnapshotFromCache();

    if (cached) {
      renderSnapshot(cached, true);
      elements.syncPill.textContent = "Hálózati hiba, cache használva";
      elements.syncText.textContent =
        "Az élő frissítés most nem sikerült, ezért az utolsó mentett adatok látszanak.";
    } else {
      elements.syncPill.textContent = "A frissítés nem sikerült";
      elements.syncText.textContent =
        "Nem sikerült elérni az AI/tech feedeket. Ellenőrizd az internetkapcsolatot, majd próbáld újra.";
      elements.newsFeed.innerHTML = createInfoMarkup("Nincs elérhető híradat.");
      elements.repoFeed.innerHTML = createInfoMarkup("Nincs elérhető repóadat.");
      elements.keywordCloud.innerHTML = '<span class="chip">Offline mód</span>';
      renderInsights([
        {
          label: "Státusz",
          value: "Külső adatok ideiglenesen nem érhetők el"
        }
      ]);
      elements.newsMeta.textContent = "Hiba";
      elements.repoMeta.textContent = "Hiba";
    }
  }
}

function hydrateFromCacheIfAvailable() {
  const cached = loadSnapshotFromCache();
  if (!cached) {
    return;
  }

  renderSnapshot(cached, true);
}

elements.refreshButton.addEventListener("click", () => {
  refreshFeeds(true);
});

hydrateFromCacheIfAvailable();
refreshFeeds(false);
setInterval(() => {
  refreshFeeds(false);
}, REFRESH_INTERVAL);
