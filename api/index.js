const express = require("express");
const cors = require("cors");
const { default: mongoose } = require("mongoose");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const cookieParser = require("cookie-parser");
const User = require("./models/User");
const Personal = require("./models/Personal");
const Objective = require("./models/Objective");
const Experience = require("./models/Experience");
const Education = require("./models/Education");
const Skills = require("./models/Skills");
const Projects = require("./models/Projects");
const Certification = require("./models/Certification");
const Reference = require("./models/Reference");
const app = express();
require("dotenv").config();
const isProd = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT || 4000);
const host = process.env.HOST || "127.0.0.1";
const jwtSecret =
  process.env.JWT_SECRET || "CHANGE_ME_IN_ENV_BEFORE_PRODUCTION";
const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: isProd,
};

const OpenAI = require("openai");
let GoogleGenAI = null;
try {
  ({ GoogleGenAI } = require("@google/genai"));
} catch (e) {
  GoogleGenAI = null;
}
const openai = new OpenAI({
  // organization: "org-to8VWX6i3oQfDD6b5jALb0Da",
  apiKey: process.env.OPEN_AI_API_KEY,
});
let dbConnectPromise = null;
const connectDB = async () => {
  if (mongoose.connection.readyState === 1) return;
  if (!dbConnectPromise) {
    dbConnectPromise = mongoose.connect(process.env.MONGO_URL).catch((err) => {
      dbConnectPromise = null;
      throw err;
    });
  }
  await dbConnectPromise;
};

app.use(express.json({ limit: "1mb" }));
const allowedOrigins = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  process.env.FRONTEND_URL,
].filter(Boolean);

const ATS_SECTION_ORDER = [
  "Contact Information",
  "Education",
  "Technical Skills",
  "Professional Experience",
  "Projects",
  "Certifications",
];

const getRequiredAtsSections = (snapshot = {}) => {
  const hasExperience =
    Array.isArray(snapshot.experience?.experiences) &&
    snapshot.experience.experiences.length > 0;
  return hasExperience
    ? [...ATS_SECTION_ORDER]
    : ATS_SECTION_ORDER.filter((title) => title !== "Professional Experience");
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const summarizeProviderError = (provider, err) => {
  const message = String(err?.message || err || "");
  const lower = message.toLowerCase();
  if (lower.includes("429") || lower.includes("too many requests") || lower.includes("quota")) {
    return `${provider}: quota/rate-limit exceeded. Try again later or use a different billed key/project.`;
  }
  if (lower.includes("not found") && lower.includes("model")) {
    return `${provider}: selected model is not available for this API version/key.`;
  }
  if (lower.includes("api key") || lower.includes("permission") || lower.includes("unauthorized")) {
    return `${provider}: API key invalid or permission denied.`;
  }
  return `${provider}: request failed.`;
};

const sanitizeResumeOutput = (text = "") =>
  String(text)
    .replace(/```(?:markdown|md|txt)?/gi, "")
    .replace(/```/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\r/g, "")
    .trim();

const extractPromptKeywords = (sourcePrompt = "") =>
  (sourcePrompt.toLowerCase().match(/\b[a-z][a-z0-9.+#/-]{2,}\b/g) || [])
    .filter(
      (w) =>
        ![
          "with",
          "and",
          "for",
          "the",
          "from",
          "that",
          "this",
          "your",
          "role",
          "resume",
          "professional",
          "friendly",
          "create",
          "build",
        ].includes(w)
    )
    .slice(0, 24);

const buildAtsKeywordHints = (prompt = "", snapshot = {}) => {
  const promptKeywords = extractPromptKeywords(prompt);
  const skillsKeywords =
    stripHtml(snapshot.skills?.content || "")
      .toLowerCase()
      .match(/\b[a-z][a-z0-9.+#/-]{2,}\b/g) || [];
  const merged = [...new Set([...promptKeywords, ...skillsKeywords])];
  return merged.slice(0, 28);
};

const inferProjectTechnologies = (description = "", fallback = "") => {
  const clean = stripHtml(description || "");
  const explicitMatch = clean.match(/technologies?\s*:\s*([^.|\n]+)/i);
  if (explicitMatch?.[1]) return explicitMatch[1].trim();
  return fallback || "React, Node.js, MongoDB";
};

const inferProjectDates = (title = "", description = "") => {
  const source = `${title} ${stripHtml(description || "")}`;
  const rangeMatch = source.match(
    /((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}|\d{4})\s*[-–]\s*((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}|present|\d{4})/i
  );
  if (!rangeMatch) return "";
  return `${rangeMatch[1]} - ${rangeMatch[2]}`.replace(/\s+/g, " ").trim();
};

const normalizeProjectBullets = (description = "") => {
  const lines = String(description || "")
    .split(/\r?\n/)
    .map((line) => stripHtml(line))
    .filter(Boolean);
  const nonMetaLines = lines.filter(
    (line) =>
      !/^technologies?\s*:/i.test(line) &&
      !/^\d{4}\s*[-–]\s*(?:\d{4}|present)$/i.test(line)
  );
  const bulletLines = nonMetaLines
    .map((line) => line.replace(/^[-*•]\s*/, "").trim())
    .filter(Boolean);

  if (bulletLines.length) return bulletLines;

  return stripHtml(description || "")
    .split(/(?<=[.!?])\s+/)
    .map((line) => line.replace(/^[-*•]\s*/, "").trim())
    .filter(
      (line) =>
        line &&
        !/^technologies?\s*:/i.test(line) &&
        !/^\d{4}\s*[-–]\s*(?:\d{4}|present)$/i.test(line)
    )
    .slice(0, 3);
};

const buildFallbackResume = (prompt = "", snapshot = {}) => {
  const personal = snapshot.personal || {};
  const objective = stripHtml(snapshot.objective?.objective || "");
  const experiences = snapshot.experience?.experiences || [];
  const projects = snapshot.projects?.project || [];
  const education = snapshot.education?.education || [];
  const skillsRaw = stripHtml(snapshot.skills?.content || "");
  const certRaw = stripHtml(snapshot.certification?.certificate || "");

  const keywords = extractPromptKeywords(prompt);
  const primary =
    keywords.slice(0, 6).join(", ") ||
    "Java, JavaScript, SQL, Spring Boot, REST APIs";
  const roleContext = prompt.trim() || "Software Developer";
  const name = personal.name || "Candidate Name";
  const contactLine = [
    personal.phone || "+1-555-123-4567",
    personal.email || "email@example.com",
    personal.linked || "linkedin.com/in/candidate",
    personal.address || "City, State",
    personal.website || "github.com/candidate",
  ].join(" | ");

  const experienceSection = experiences.length
    ? experiences
        .map(
          (exp) => `### ${exp.jobTitle || "Software Engineer"} | ${exp.companyName || "Company Name"} | ${
            exp.start || "MM YYYY"
          } - ${exp.end || "Present"}
- ${stripHtml(exp.details || "Built and maintained production features with measurable impact.")}`
        )
        .join("\n\n")
    : "";

  const projectSection = projects.length
    ? projects
        .map(
          (p) => {
            const bullets = normalizeProjectBullets(
              p.description || "Implemented features aligned with production-quality engineering standards."
            );
            const dates = inferProjectDates(p.title, p.description);
            return `### ${p.title || "Project"}${dates ? ` | ${dates}` : ""}
*Technologies Used: ${inferProjectTechnologies(p.description, primary)}*
${bullets.map((bullet) => `- ${bullet}`).join("\n")}`;
          }
        )
        .join("\n\n")
    : `### Resume Builder Platform | 2024 - 2025
*Technologies Used: React, Node.js, MongoDB*
- Built an ATS-friendly resume generation workflow with structured sections and keyword-targeted output.
- Added provider failover strategy (primary AI provider with deterministic fallback) to ensure consistent generation.
- Implemented stable API contracts and error handling to reduce generation failures in production-like scenarios.`;

  const educationSection = education.length
    ? education
        .map(
          (ed) =>
            `### ${ed.school || "University"} | ${ed.year || "Year N/A"}\n${
              ed.course || "Degree"
            }\n- ${ed.grade || "Grade details not provided"}`
        )
        .join("\n\n")
    : "### University Name | 2018 - 2022\nBachelor of Technology in Computer Science";

  return `# ${name}

## Contact Information
${contactLine}

## Education
${educationSection}

## Technical Skills
- **Role Target:** ${roleContext}
- **Programming Languages:** ${primary}
- **ATS Keywords:** ${keywords.slice(0, 12).join(", ") || primary}
- **Backend Technologies:** API design, authentication, authorization, distributed systems
- **Frontend Technologies:** HTML5, CSS3, React/Angular
- **Databases:** MySQL, MongoDB
- **Tools \u0026 Technologies:** Git, GitHub, VS Code, Postman
- **Additional Skills:** ${skillsRaw || "Not provided"}

${experienceSection ? `## Professional Experience
${experienceSection}

` : ""}## Projects
${projectSection}

## Certifications
${certRaw ? `- ${certRaw.replace(/\n+/g, "\n- ")}` : "- Professional certification details not provided"}
`;
};

const buildAtsPrompt = (
  userPrompt,
  candidateContext = "",
  options = { hasExperience: true, atsKeywords: [] }
) => `You are writing a highly professional ATS resume aligned with the user's template style.
Return ONLY markdown, with no preface and no code fences.

Mandatory structure:
- First line must be candidate name as H1: # <Candidate Name>
- Then use EXACT section headings in this order:
  ## Contact Information
  ## Education
  ## Technical Skills
  ## Professional Experience (include only if formal experience exists)
  ## Projects
  ## Certifications
- Keep it single-column, ATS-safe, no tables, no emojis, no decorative symbols.
- Header format must be:
  - Candidate name centered (H1)
  - Next line contact row with icons: phone, email, LinkedIn, GitHub
  - Contact row example format: "☎ +91 ...   ✉ email@...   in LinkedIn   gh GitHub"
- Contact Information line may use simple text icons like phone/mail/linkedin/github.
- Use concise recruiter-ready phrasing similar to professional one-page resumes.
- For education/project entries, keep line-based format (title/institute + dates + bullets) similar to classic ATS templates.
- For each project, format it as:
  - ### Project Name | 2024 - 2025
  - next line *Technologies Used: Java, Spring Boot, Angular, MySQL*
  - then 3-4 concise implementation bullets
  - do not include GitHub or Live Link text in project heading
- Do not output HTML entities like &nbsp; or &amp;.
- If no formal experience exists, do not invent jobs.
- Ensure these ATS keywords are naturally included where relevant:
${(options.atsKeywords || []).map((k) => `- ${k}`).join("\n")}

Content quality:
- Prioritize keywords from the user prompt naturally.
- Keep project bullets concrete and impact-focused.
- Use professional wording and clean formatting.
- Treat candidate source data as primary truth.

User requirements:
${userPrompt}

Candidate source data:
${candidateContext}

Candidate has formal experience: ${options.hasExperience ? "yes" : "no"}`;

const decodeHtmlEntities = (value = "") =>
  String(value)
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"');

const stripHtml = (value = "") =>
  decodeHtmlEntities(String(value))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const formatList = (items = []) => (items.length ? items.join("\n") : "- Not provided");

const getLatestByUser = (Model, userId) =>
  Model.findOne({ user: userId }).sort({ _id: -1 }).lean();

const fetchResumeSnapshotByUser = async (userId) => {
  const [
    personal,
    objective,
    experience,
    education,
    skills,
    projects,
    certification,
    reference,
  ] = await Promise.all([
    getLatestByUser(Personal, userId),
    getLatestByUser(Objective, userId),
    getLatestByUser(Experience, userId),
    getLatestByUser(Education, userId),
    getLatestByUser(Skills, userId),
    getLatestByUser(Projects, userId),
    getLatestByUser(Certification, userId),
    getLatestByUser(Reference, userId),
  ]);

  return {
    personal: personal || null,
    objective: objective || null,
    experience: experience || null,
    education: education || null,
    skills: skills || null,
    projects: projects || null,
    certification: certification || null,
    reference: reference || null,
  };
};

const buildSnapshotContext = (snapshot = {}, rolePrompt = "") => {
  const personal = snapshot.personal || {};
  const objective = snapshot.objective?.objective || "";
  const experiences = snapshot.experience?.experiences || [];
  const education = snapshot.education?.education || [];
  const projects = snapshot.projects?.project || [];
  const referees = snapshot.reference?.referees || [];
  const rawSkills = stripHtml(snapshot.skills?.content || "");
  const rawCertifications = stripHtml(snapshot.certification?.certificate || "");

  const experienceLines = experiences.map((exp, idx) => {
    const details = stripHtml(exp.details || "");
    return `- ${idx + 1}. ${exp.jobTitle || "Role"} at ${
      exp.companyName || "Company"
    } (${exp.start || "N/A"} - ${exp.end || "Present"}): ${details || "No details provided"}`;
  });

  const projectLines = projects.map((p, idx) => {
    const details = stripHtml(p.description || "");
    return `- ${idx + 1}. ${p.title || "Project"}: ${details || "No details provided"}`;
  });

  const educationLines = education.map((ed, idx) => {
    return `- ${idx + 1}. ${ed.course || "Course"} | ${ed.school || "Institute"} | ${
      ed.year || "Year N/A"
    } | ${ed.grade || "Grade N/A"}`;
  });

  const referenceLines = referees.map((ref, idx) => {
    return `- ${idx + 1}. ${ref.name || "Referee"} | ${ref.title || "Title"} | ${
      ref.companyName || "Company"
    } | ${ref.email || "email N/A"} | ${ref.phone || "phone N/A"}`;
  });

  return `Target role prompt: ${rolePrompt || "Not provided"}

Candidate source data (must be used as base facts):
- Name: ${personal.name || "Candidate Name"}
- Email: ${personal.email || "email@example.com"}
- Phone: ${personal.phone || "+1-555-123-4567"}
- Address: ${personal.address || "City, State"}
- Portfolio/Website: ${personal.website || "Not provided"}
- LinkedIn: ${personal.linked || "Not provided"}

Objective:
${objective || "Not provided"}

Skills (raw input):
${rawSkills || "Not provided"}

Experience:
${formatList(experienceLines)}

Projects:
${formatList(projectLines)}

Education:
${formatList(educationLines)}

Certifications and achievements (raw input):
${rawCertifications || "Not provided"}

References:
${formatList(referenceLines)}`;
};

const getSnapshotMissingSections = (snapshot = {}) => {
  const missing = [];
  if (!snapshot.personal?.name || !snapshot.personal?.email || !snapshot.personal?.phone) {
    missing.push("personal/contact");
  }
  if (!stripHtml(snapshot.objective?.objective || "")) {
    missing.push("objective");
  }
  if (!Array.isArray(snapshot.education?.education) || snapshot.education.education.length === 0) {
    missing.push("education");
  }
  if (!stripHtml(snapshot.skills?.content || "")) {
    missing.push("skills");
  }
  if (!Array.isArray(snapshot.projects?.project) || snapshot.projects.project.length === 0) {
    missing.push("projects");
  }
  return missing;
};

const scoreResumeAts = (
  resumeText = "",
  sourcePrompt = "",
  options = { requiredSections: ATS_SECTION_ORDER }
) => {
  const text = resumeText.toLowerCase();
  let score = 0;
  const checks = [];
  const warnings = [];

  const hasSection = (title) => text.includes(title.toLowerCase());
  const sectionTitles = (options.requiredSections || ATS_SECTION_ORDER).map((s) =>
    s.toLowerCase()
  );
  for (const title of sectionTitles) {
    if (hasSection(title)) {
      score += 7;
      checks.push(`section:${title}`);
    } else {
      warnings.push(`Missing section: ${title}`);
    }
  }

  if (
    /(email|e-mail).*(phone|mobile)|(phone|mobile).*(email|e-mail)/i.test(
      resumeText
    )
  ) {
    score += 10;
    checks.push("contact-info");
  } else {
    warnings.push("Contact information may be incomplete.");
  }

  const bulletCount = (resumeText.match(/^\s*[-*]\s+/gm) || []).length;
  if (bulletCount >= 10) {
    score += 10;
    checks.push("bullet-density");
  } else {
    warnings.push("Low bullet density. Add concise impact bullets.");
  }

  const metricCount = (
    resumeText.match(/\b\d+%|\b\d+\+|\b\d{2,}\b/g) || []
  ).length;
  if (metricCount >= 4) {
    score += 10;
    checks.push("metrics");
  } else {
    warnings.push("Add more quantified outcomes (%, +, scale numbers).");
  }

  const likelyTableSyntax =
    /^\s*\|.+\|\s*$/m.test(resumeText) || /^\s*---+\s*\|/m.test(resumeText);
  if (!likelyTableSyntax && !/\t/.test(resumeText)) {
    score += 6;
    checks.push("no-tables");
  } else {
    warnings.push("Avoid table-like formatting for ATS.");
  }
  if (!/[^\x00-\x7F]/.test(resumeText)) {
    score += 4;
    checks.push("ascii-friendly");
  }

  const keywords = extractPromptKeywords(sourcePrompt);
  let keywordHits = 0;
  for (const k of keywords) {
    if (text.includes(k)) keywordHits += 1;
  }
  const keywordCoverage = keywords.length ? keywordHits / keywords.length : 1;
  score += Math.round(keywordCoverage * 20);
  checks.push(`keyword-coverage:${Math.round(keywordCoverage * 100)}%`);
  if (keywordCoverage < 0.45) {
    warnings.push("Keyword alignment with target role is low.");
  }

  return { score: Math.min(100, score), checks, warnings };
};

const buildDeterministicAtsRecommendations = ({
  snapshot = {},
  sourcePrompt = "",
  resumeText = "",
  ats = { warnings: [], checks: [], score: 0 },
  missingSections = [],
}) => {
  const recommendations = [];
  const objective = stripHtml(snapshot.objective?.objective || "");
  const skills = stripHtml(snapshot.skills?.content || "");
  const projects = snapshot.projects?.project || [];
  const promptKeywords = extractPromptKeywords(sourcePrompt);
  const text = String(resumeText || "").toLowerCase();
  const missingKeywords = promptKeywords.filter((keyword) => !text.includes(keyword)).slice(0, 5);
  const roleFocus =
    sourcePrompt
      .replace(/^build\s+an?\s+ats-friendly\s+resume\s+for\s+/i, "")
      .replace(/^create\s+an?\s+ats-friendly\s+resume\s+for\s+/i, "")
      .trim() || "your target role";
  const objectiveSnippet = objective
    ? objective.slice(0, 110) + (objective.length > 110 ? "..." : "")
    : "";

  if (objective) {
    recommendations.push(
      `Refine the summary and project bullets so they clearly support a ${roleFocus} profile, especially around "${objectiveSnippet}".`
    );
  } else {
    recommendations.push(
      `Add a focused objective tailored to ${roleFocus} so the resume immediately matches the role, tools, and domain expectations.`
    );
  }

  if (missingKeywords.length) {
    recommendations.push(
      `Increase keyword alignment by naturally incorporating terms like ${missingKeywords.join(
        ", "
      )} across the objective, skills, and project bullets.`
    );
  }

  if ((resumeText.match(/\b\d+%|\b\d+\+|\b\d{2,}\b/g) || []).length < 4) {
    recommendations.push(
      "Strengthen ATS impact signals by adding measurable outcomes such as latency reduction, user scale, accuracy, throughput, or percentage improvements."
    );
  }

  if (projects.length > 0) {
    recommendations.push(
      "Rewrite project bullets in an action-result format so each line highlights what you built, which technologies you used, and the outcome it delivered."
    );
  }

  if (!skills || skills.length < 40) {
    recommendations.push(
      "Expand the Technical Skills section with role-relevant categories such as languages, frameworks, databases, cloud/dev tools, and testing utilities."
    );
  }

  if (missingSections.length) {
    recommendations.push(
      `Complete the missing sections (${missingSections.join(
        ", "
      )}) so the resume feels more complete and gives ATS more searchable context.`
    );
  }

  for (const warning of ats.warnings || []) {
    if (/keyword alignment/i.test(warning)) {
      recommendations.push(
        "Mirror the job description vocabulary more closely in headings, skills, and project descriptions without making the resume feel repetitive."
      );
    }
    if (/bullet density/i.test(warning)) {
      recommendations.push(
        "Add 3 to 4 concise bullets under each project so the resume shows enough depth for ATS parsing and recruiter review."
      );
    }
    if (/contact information/i.test(warning)) {
      recommendations.push(
        "Keep contact details complete and consistent, including phone, email, LinkedIn, and GitHub or portfolio when available."
      );
    }
  }

  return [...new Set(recommendations)].slice(0, 5);
};

const buildAtsRecommendationPrompt = ({
  snapshot = {},
  sourcePrompt = "",
  resumeText = "",
  ats = { score: 0, warnings: [], checks: [] },
  missingSections = [],
}) => {
  const objective = stripHtml(snapshot.objective?.objective || "");
  const skills = stripHtml(snapshot.skills?.content || "");
  return `You are a Google Gemini ATS resume reviewer.
Return ONLY 4 short bullet recommendations, each on a new line starting with "- ".
Focus on improving ATS score for the target role using the candidate objective, current resume text, and ATS weak points.
Be specific, concise, and actionable.
Do not repeat the same advice in different words.
Mention missing keywords or weak sections when relevant.

Target role prompt:
${sourcePrompt || "Not provided"}

Candidate objective:
${objective || "Not provided"}

Skills:
${skills || "Not provided"}

Missing profile sections:
${missingSections.length ? missingSections.join(", ") : "None"}

ATS score:
${ats.score || 0}

ATS warnings:
${(ats.warnings || []).map((warning) => `- ${warning}`).join("\n") || "- None"}

Current resume:
${resumeText || "Not provided"}`;
};

const generateAtsRecommendations = async ({
  snapshot = {},
  sourcePrompt = "",
  resumeText = "",
  ats = { score: 0, warnings: [], checks: [] },
  missingSections = [],
}) => {
  const deterministic = buildDeterministicAtsRecommendations({
    snapshot,
    sourcePrompt,
    resumeText,
    ats,
    missingSections,
  });

  const key = process.env.GEMINI_API_KEY;
  if (!key || key === "dummy-key") {
    return deterministic;
  }

  try {
    const recommendationPrompt = buildAtsRecommendationPrompt({
      snapshot,
      sourcePrompt,
      resumeText,
      ats,
      missingSections,
    });
    const result = await generateResumeWithGemini(recommendationPrompt);
    const suggestions = String(result?.text || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^[-*]\s+/.test(line))
      .map((line) => line.replace(/^[-*]\s+/, "").trim())
      .filter(Boolean);

    return suggestions.length ? suggestions.slice(0, 5) : deterministic;
  } catch (error) {
    return deterministic;
  }
};

const generateResumeWithGemini = async (prompt) => {
  const modelCandidates = (process.env.GEMINI_MODELS || "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  const resolvedModels = modelCandidates.length
    ? modelCandidates
    : ["gemini-2.0-flash", "gemini-1.5-flash"];
  const maxModels = Math.max(
    1,
    Number.parseInt(process.env.GEMINI_MAX_MODELS || "1", 10) || 1
  );
  const maxAttempts = Math.max(
    1,
    Number.parseInt(process.env.GEMINI_RETRY_ATTEMPTS || "1", 10) || 1
  );
  const apiVersions = (process.env.GEMINI_API_VERSIONS || "v1beta,v1")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

  const key = process.env.GEMINI_API_KEY;
  if (!key || key === "dummy-key") {
    throw new Error("Gemini API key not configured");
  }

  let lastError = null;

  // Try official Google SDK path first (more stable model/API handling).
  if (GoogleGenAI) {
    try {
      const ai = new GoogleGenAI({ apiKey: key });
      for (const model of resolvedModels.slice(0, maxModels)) {
        try {
          const result = await ai.models.generateContent({
            model,
            contents: prompt,
            config: {
              temperature: 0.25,
              topP: 0.8,
              maxOutputTokens: 2200,
            },
          });
          const text = result?.text?.trim() || "";
          if (text) {
            return { text, provider: `gemini-sdk:${model}` };
          }
          throw new Error(`${model}: empty SDK response`);
        } catch (sdkModelError) {
          lastError = sdkModelError;
          if (
            String(sdkModelError?.message || "").includes("429") ||
            String(sdkModelError?.message || "").toLowerCase().includes("too many requests")
          ) {
            throw sdkModelError;
          }
        }
      }
    } catch (sdkError) {
      lastError = sdkError;
      if (
        String(sdkError?.message || "").includes("429") ||
        String(sdkError?.message || "").toLowerCase().includes("too many requests")
      ) {
        throw sdkError;
      }
    }
  }

  for (const model of resolvedModels.slice(0, maxModels)) {
    for (const apiVersion of apiVersions) {
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          const endpoint = `https://generativelanguage.googleapis.com/${apiVersion}/models/${model}:generateContent?key=${encodeURIComponent(
            key
          )}`;
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 20000);
          const response = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: {
                temperature: 0.25,
                topP: 0.8,
                maxOutputTokens: 2200,
              },
            }),
            signal: controller.signal,
          });
          clearTimeout(timeout);

          const data = await response.json();
          if (!response.ok) {
            const msg =
              data?.error?.message ||
              `Gemini API failed (${response.status})`;
            throw new Error(`${model}@${apiVersion}#${attempt}: ${msg}`);
          }

          const text =
            data?.candidates?.[0]?.content?.parts
              ?.map((p) => p?.text || "")
              .join("\n")
              .trim() || "";
          if (text) return { text, provider: `gemini-rest:${model}` };
          throw new Error(`${model}@${apiVersion}#${attempt}: Empty response text`);
        } catch (err) {
          lastError = err;
          const msg = String(err?.message || "");
          if (msg.includes("429") || msg.toLowerCase().includes("too many requests")) {
            throw err;
          }
          if (attempt < maxAttempts) {
            await sleep(400 * attempt);
          }
        }
      }
    }
  }

  throw lastError || new Error("Gemini generation failed");
};

const generateResumeWithOpenAI = async (prompt) => {
  const key = process.env.OPEN_AI_API_KEY;
  if (!key || key === "dummy-key") {
    throw new Error("OpenAI API key not configured");
  }

  const completion = await openai.chat.completions.create({
    model: process.env.OPEN_AI_MODEL || "gpt-4o-mini",
    temperature: 0.25,
    messages: [
      {
        role: "system",
        content:
          "You are an ATS resume specialist. Output only final markdown resume.",
      },
      { role: "user", content: prompt },
    ],
  });

  const text = completion?.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("OpenAI returned empty content");
  return { text, provider: `openai:${process.env.OPEN_AI_MODEL || "gpt-4o-mini"}` };
};

app.use(
  cors({
    credentials: true,
    origin: (origin, callback) => {
      // Allow non-browser tools (no origin header) and configured frontend origins.
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error(`CORS blocked for origin: ${origin}`));
    },
  })
);
app.use(cookieParser());
const bcryptSalt = bcrypt.genSaltSync(10);
app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    mongoReadyState: mongoose.connection.readyState,
    uptimeSec: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});
app.get("/api/test", async (req, res) => {
  try {
    await connectDB();
    res.json("Test Ok");
  } catch (e) {
    console.log("DB connection failed on /api/test", e?.message);
    res.status(503).json("Database connection failed");
  }
});
app.post("/api/register", async (req, res) => {
  const { username, email, password } = req.body;

  if (!username || !email || !password) {
    return res.status(400).json("Username, email and password are required");
  }

  try {
    await connectDB();
    const existingUser = await User.findOne({
      $or: [{ username }, { email }],
    }).lean();
    if (existingUser) {
      if (existingUser.username === username) {
        return res.status(409).json("Username already exists");
      }
      if (existingUser.email === email) {
        return res.status(409).json("Email already exists");
      }
      return res.status(409).json("Username or email already exists");
    }

    const userData = await User.create({
      username,
      email,
      password: bcrypt.hashSync(password, bcryptSalt),
    });
    res.json(userData);
  } catch (e) {
    if (e?.code === 11000) {
      return res.status(409).json("Username or email already exists");
    }
    console.log("Failed to create User", e);
    res.status(422).json("Registration failed. Check MongoDB connection.");
  }
});
const getUserDataFromToken = (req) => {
  return new Promise((resolve) => {
    const token = req.cookies?.token;
    if (!token) {
      resolve({});
      return;
    }
    jwt.verify(token, jwtSecret, {}, (e, userData) => {
      if (e || !userData) {
        resolve({});
        return;
      }
      resolve(userData);
    });
  });
};
const requireAuthUser = async (req, res) => {
  const userData = await getUserDataFromToken(req);
  if (!userData?.id) {
    res.status(401).json("Unauthorized");
    return null;
  }
  return userData;
};
app.post("/api/login", async (req, res) => {
  try {
    await connectDB();
    const { username, password } = req.body;
    const userData = await User.findOne({ username });
    if (userData) {
      const passOk = bcrypt.compareSync(password, userData.password);
      if (passOk) {
        jwt.sign(
          {
            username: userData.username,
            id: userData._id,
          },
          jwtSecret,
          { expiresIn: "7d" },
          (e, token) => {
            if (e) throw e;
            res.cookie("token", token, cookieOptions).json(userData);
          }
        );
      } else {
        res.status(401).json("Password did not match");
      }
    } else {
      res.status(404).json("User details not found");
    }
  } catch (e) {
    console.log("Login failed", e);
    res.status(503).json("Login failed. Check MongoDB connection.");
  }
});
app.get("/api/profile", async (req, res) => {
  const { token } = req.cookies;
  if (!token) {
    res.json(null);
    return;
  }
  try {
    await connectDB();
    jwt.verify(token, jwtSecret, {}, async (err, user) => {
      if (err || !user?.id) {
        res.json(null);
        return;
      }
      const { username, email, _id } = await User.findById(user.id);
      res.json({ username, email, _id });
    });
  } catch (e) {
    console.log("Profile fetch failed", e);
    res.status(503).json("Profile fetch failed. Check MongoDB connection.");
  }
});
app.post("/api/logout", (req, res) => {
  res.clearCookie("token", cookieOptions).json(true);
});
// Post details to the database
app.post("/api/personal", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;

  const { name, email, address, phone, website, linked } = req.body;
  try {
    const postData = await Personal.findOneAndUpdate(
      { user: userData.id },
      { name, email, address, phone, website, linked },
      { new: true, upsert: true, setDefaultsOnInsert: true, sort: { _id: -1 } }
    );
    res.json(postData);
  } catch (e) {
    res.status(500).json("Failed to post details");
  }
});
app.post("/api/objective", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { objective } = req.body;

  try {
    const postData = await Objective.findOneAndUpdate(
      { user: userData.id },
      { objective },
      { new: true, upsert: true, setDefaultsOnInsert: true, sort: { _id: -1 } }
    );
    res.json(postData);
  } catch (e) {
    res.status(500).json("Failed to post details");
  }
});
app.post("/api/experience", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { experiences } = req.body;

  try {
    const postData = await Experience.findOneAndUpdate(
      { user: userData.id },
      { experiences },
      { new: true, upsert: true, setDefaultsOnInsert: true, sort: { _id: -1 } }
    );
    res.json(postData);
  } catch (e) {
    res.status(500).json("Failed to post details");
  }
});
app.post("/api/education", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  // res.json(userData)
  const { education } = req.body;

  try {
    const postData = await Education.findOneAndUpdate(
      { user: userData.id },
      { education },
      { new: true, upsert: true, setDefaultsOnInsert: true, sort: { _id: -1 } }
    );
    res.json(postData);
  } catch (e) {
    res.status(500).json("Failed to post details");
  }
});
app.post("/api/skills", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { content } = req.body;

  try {
    const postData = await Skills.findOneAndUpdate(
      { user: userData.id },
      { content },
      { new: true, upsert: true, setDefaultsOnInsert: true, sort: { _id: -1 } }
    );
    res.json(postData);
  } catch (e) {
    res.status(500).json("Failed to post details");
  }
});
app.post("/api/projects", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { project } = req.body;

  try {
    const postData = await Projects.findOneAndUpdate(
      { user: userData.id },
      { project },
      { new: true, upsert: true, setDefaultsOnInsert: true, sort: { _id: -1 } }
    );
    res.json(postData);
  } catch (e) {
    res.status(500).json("Failed to post details");
  }
});
app.post("/api/certifications", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { certificate } = req.body;

  try {
    const postData = await Certification.findOneAndUpdate(
      { user: userData.id },
      { certificate },
      { new: true, upsert: true, setDefaultsOnInsert: true, sort: { _id: -1 } }
    );
    res.json(postData);
  } catch (e) {
    res.status(500).json("Failed to post details");
  }
});
app.post("/api/reference", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { referees } = req.body;
  // res.json(referees)
  try {
    const postData = await Reference.findOneAndUpdate(
      { user: userData.id },
      { referees },
      { new: true, upsert: true, setDefaultsOnInsert: true, sort: { _id: -1 } }
    );
    res.json(postData);
  } catch (e) {
    res.status(500).json("Failed to post details");
  }
});
// Fetch all Details for the resume Download
app.get("/api/resume", async (req, res) => {
  await connectDB();
  const userData = await getUserDataFromToken(req);
  try {
    const personal = await getLatestByUser(Personal, userData.id);
    const objective = await getLatestByUser(Objective, userData.id);
    const experience = await getLatestByUser(Experience, userData.id);
    const education = await getLatestByUser(Education, userData.id);
    const skills = await getLatestByUser(Skills, userData.id);
    const projects = await getLatestByUser(Projects, userData.id);
    const certification = await getLatestByUser(Certification, userData.id);
    const reference = await getLatestByUser(Reference, userData.id);

    const resumeData = {
      personal: personal ? [personal] : [],
      objective: objective ? [objective] : [],
      experience: experience ? [experience] : [],
      education: education ? [education] : [],
      skills: skills ? [skills] : [],
      projects: projects ? [projects] : [],
      certification: certification ? [certification] : [],
      reference: reference ? [reference] : [],
    };
    res.json(resumeData);
  } catch (e) {
    console.error("Failed to fetch resume data", e);
    res.status(500).json({ error: "Failed to fetch resume data" });
  }
});

// Fetch details from the database for edit purposes
app.get("/api/personal", async (req, res) => {
  await connectDB();
  const userData = await getUserDataFromToken(req);
  try {
    const personal = await getLatestByUser(Personal, userData.id);
    res.json(personal);
  } catch (e) {
    console.error("Failed to fetch personal details", e);
    res.status(500).json({ error: "Failed to fetch personal details" });
  }
});
app.get("/api/objective", async (req, res) => {
  await connectDB();
  const userData = await getUserDataFromToken(req);
  try {
    const objective = await getLatestByUser(Objective, userData.id);
    res.json(objective);
  } catch (e) {
    console.error("Failed to fetch Objective", e);
    res.status(500).json({ error: "Failed to fetch Objective" });
  }
});
app.get("/api/experience", async (req, res) => {
  await connectDB();
  const userData = await getUserDataFromToken(req);
  try {
    const experience = await getLatestByUser(Experience, userData.id);
    res.json(experience);
  } catch (e) {
    console.error("Failed to fetch Experience details", e);
    res.status(500).json({ error: "Failed to fetch Experience details" });
  }
});
app.get("/api/education", async (req, res) => {
  await connectDB();
  const userData = await getUserDataFromToken(req);
  // res.json(userData.id)
  try {
    const education = await getLatestByUser(Education, userData.id);
    res.json(education);
  } catch (e) {
    console.error("Failed to fetch Education Details", e);
    res.status(500).json({ error: "Failed to fetch  Education Details" });
  }
});
app.get("/api/skills", async (req, res) => {
  await connectDB();
  const userData = await getUserDataFromToken(req);
  try {
    const skills = await getLatestByUser(Skills, userData.id);
    res.json(skills);
  } catch (e) {
    console.error("Failed to fetch Skills Details", e);
    res.status(500).json({ error: "Failed to fetch  Skills Details" });
  }
});
app.get("/api/projects", async (req, res) => {
  await connectDB();
  const userData = await getUserDataFromToken(req);
  try {
    const projects = await getLatestByUser(Projects, userData.id);
    res.json(projects);
  } catch (e) {
    console.error("Failed to fetch Projects Details", e);
    res.status(500).json({ error: "Failed to fetch  Projects Details" });
  }
});
app.get("/api/certification", async (req, res) => {
  await connectDB();
  const userData = await getUserDataFromToken(req);
  try {
    const certification = await getLatestByUser(Certification, userData.id);
    res.json(certification);
  } catch (e) {
    console.error("Failed to fetch Certification Details", e);
    res.status(500).json({ error: "Failed to fetch  Certification Details" });
  }
});
app.get("/api/referee", async (req, res) => {
  await connectDB();
  const userData = await getUserDataFromToken(req);
  try {
    const referee = await getLatestByUser(Reference, userData.id);
    res.json(referee);
  } catch (e) {
    console.error("Failed to fetch Referee Details", e);
    res.status(500).json({ error: "Failed to fetch  Referee Details" });
  }
});

// Edit details and update them to Mongo Atlas DB
app.put("/api/personal", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { name, email, address, phone, website, linked } = req.body;
  try {
    const personal = await Personal.findOneAndUpdate(
      { user: userData.id },
      { name, email, address, phone, website, linked },
      { new: true, sort: { _id: -1 } }
    );
    if (!personal) {
      return res.status(404).json("Personal details not found");
    }
    res.json(personal);
  } catch (e) {
    console.log("Failed to update personal details", e);
    res.status(500).json("Failed to update personal details");
  }
});
app.put("/api/objective", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { objective } = req.body;
  try {
    const objectiveDetails = await Objective.findOneAndUpdate(
      { user: userData.id },
      { objective },
      { new: true, sort: { _id: -1 } }
    );
    if (!objectiveDetails) {
      return res.status(404).json("Objective details not found");
    }
    res.json(objectiveDetails);
  } catch (e) {
    console.log("Failed to update objective details", e);
    res.status(500).json("Failed to update objective details");
  }
});
app.put("/api/experience", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { experiences } = req.body;
  try {
    const experience = await Experience.findOneAndUpdate(
      { user: userData.id },
      { experiences },
      { new: true, sort: { _id: -1 } }
    );
    if (!experience) {
      return res.status(404).json("Experience details not found");
    }
    res.json(experience);
  } catch (e) {
    console.log("Failed to update experience details", e);
    res.status(500).json("Failed to update experience details");
  }
});
app.put("/api/education", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { education } = req.body;
  try {
    const educations = await Education.findOneAndUpdate(
      { user: userData.id },
      { education },
      { new: true, sort: { _id: -1 } }
    );
    if (!educations) {
      return res.status(404).json("Education details not found");
    }
    res.json(educations);
  } catch (e) {
    console.log("Failed to update education details", e);
    res.status(500).json("Failed to update education details");
  }
});
app.put("/api/skills", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { content } = req.body;
  try {
    const skills = await Skills.findOneAndUpdate(
      { user: userData.id },
      { content },
      { new: true, sort: { _id: -1 } }
    );
    if (!skills) {
      return res.status(404).json("Skills details not found");
    }
    res.json(skills);
  } catch (e) {
    console.log("Failed to update skills details", e);
    res.status(500).json("Failed to update skills details");
  }
});
app.put("/api/projects", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { project } = req.body;
  try {
    const projects = await Projects.findOneAndUpdate(
      { user: userData.id },
      { project },
      { new: true, sort: { _id: -1 } }
    );
    if (!projects) {
      return res.status(404).json("Project details not found");
    }
    res.json(projects);
  } catch (e) {
    console.log("Failed to update projects details", e);
    res.status(500).json("Failed to update projects details");
  }
});
app.put("/api/certifications", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { certificate } = req.body;
  try {
    const certification = await Certification.findOneAndUpdate(
      { user: userData.id },
      { certificate },
      { new: true, sort: { _id: -1 } }
    );
    if (!certification) {
      return res.status(404).json("Certification details not found");
    }
    res.json(certification);
  } catch (e) {
    console.log("Failed to update certification details", e);
    res.status(500).json("Failed to update certification details");
  }
});
app.put("/api/reference", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  const { referees } = req.body;
  try {
    const reference = await Reference.findOneAndUpdate(
      { user: userData.id },
      { referees },
      { new: true, sort: { _id: -1 } }
    );
    if (!reference) {
      return res.status(404).json("Reference details not found");
    }
    res.json(reference);
  } catch (e) {
    console.log("Failed to update reference details", e);
    res.status(500).json("Failed to update reference details");
  }
});
// Delete Resume Details
app.delete("/api/personal", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  try {
    const personal = await Personal.deleteOne({ user: userData.id });
    if (personal.deletedCount === 0) {
      return res.status(404).json({ error: "Details not found" });
    }
    res.json({ message: "Personal Details deleted successfully" });
  } catch (e) {
    console.log("Failed to delete Personal details", e);
    res.status(422).json("Failed to delete Personal details");
  }
});

app.delete("/api/objective", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  try {
    const objective = await Objective.deleteOne({ user: userData.id });
    if (objective.deletedCount === 0) {
      return res.status(404).json({ error: "Details not found" });
    }
    res.json({ message: "Objective Details deleted successfully" });
  } catch (e) {
    console.log("Failed to delete Objective details", e);
    res.status(422).json("Failed to delete Objective details");
  }
});
app.delete("/api/experience/:id", async (req, res) => {
  await connectDB();
  const { id } = req.params;
  const userData = await requireAuthUser(req, res);
  if (!userData) return;

  try {
    const experience = await Experience.findOneAndUpdate(
      { user: userData.id, "experiences._id": id },
      { $pull: { experiences: { _id: id } } },
      { new: true }
    );
    if (!experience) {
      return res.status(404).json({ error: "Details not found" });
    }
    res.json({ message: "Experience Details deleted successfully" });
  } catch (e) {
    console.log("Failed to delete Experience details", e);
    res.status(422).json("Failed to delete Experience details");
  }
});

app.delete("/api/education/:id", async (req, res) => {
  await connectDB();
  const { id } = req.params;
  const userData = await requireAuthUser(req, res);
  if (!userData) return;

  try {
    const education = await Education.findOneAndUpdate(
      { user: userData.id, "education._id": id },
      { $pull: { education: { _id: id } } },
      { new: true }
    );
    if (!education) {
      return res.status(404).json({ error: "Details not found" });
    }
    res.json({ message: "Education Details deleted successfully" });
  } catch (e) {
    console.log("Failed to delete Education details", e);
    res.status(422).json("Failed to delete Education details");
  }
});

app.delete("/api/skills", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  try {
    const skills = await Skills.deleteOne({ user: userData.id });
    if (!skills) {
      return res.status(404).json({ error: "Details not found" });
    }
    res.json({ message: "skills Details deleted successfully" });
  } catch (e) {
    console.log("Failed to delete skills details", e);
    res.status(422).json("Failed to delete skills details");
  }
});

app.delete("/api/project/:id", async (req, res) => {
  await connectDB();
  const { id } = req.params;
  const userData = await requireAuthUser(req, res);
  if (!userData) return;

  try {
    const projects = await Projects.findOneAndUpdate(
      { user: userData.id, "project._id": id },
      { $pull: { project: { _id: id } } },
      { new: true }
    );
    if (!projects) {
      return res.status(404).json({ error: "Details not found" });
    }
    res.json({ message: "project Details deleted successfully" });
  } catch (e) {
    console.log("Failed to delete project details", e);
    res.status(422).json("Failed to delete project details");
  }
});

app.delete("/api/certification", async (req, res) => {
  await connectDB();
  const userData = await requireAuthUser(req, res);
  if (!userData) return;
  try {
    const certification = await Certification.deleteOne({ user: userData.id });
    if (!certification) {
      return res.status(404).json({ error: "Details not found" });
    }
    res.json({ message: "certification Details deleted successfully" });
  } catch (e) {
    console.log("Failed to delete certification details", e);
    res.status(422).json("Failed to delete certification details");
  }
});

app.delete("/api/reference/:id", async (req, res) => {
  await connectDB();
  const { id } = req.params;
  const userData = await requireAuthUser(req, res);
  if (!userData) return;

  try {
    const reference = await Reference.findOneAndUpdate(
      { user: userData.id, "referees._id": id },
      { $pull: { referees: { _id: id } } },
      { new: true }
    );
    if (!reference) {
      return res.status(404).json({ error: "Details not found" });
    }
    res.json({ message: "Referee Details deleted successfully" });
  } catch (e) {
    console.log("Failed to delete Referee details", e);
    res.status(422).json("Failed to delete Referee details");
  }
});
// Post details for AI prompt to generate a resume Sample
app.post("/api/generate-resume", async (req, res) => {
  try {
    const { prompt } = req.body;
    if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({ error: "Prompt is required" });
    }
    await connectDB();
    const userData = await requireAuthUser(req, res);
    if (!userData) return;

    const snapshot = await fetchResumeSnapshotByUser(userData.id);
    const candidateContext = buildSnapshotContext(snapshot, prompt);
    const missingSections = getSnapshotMissingSections(snapshot);
    const requiredSections = getRequiredAtsSections(snapshot);
    const hasExperience = requiredSections.includes("Professional Experience");
    const atsKeywords = buildAtsKeywordHints(prompt, snapshot);
    const geminiStrict = String(process.env.GEMINI_STRICT || "false").toLowerCase() === "true";

    const primaryPrompt = buildAtsPrompt(prompt, candidateContext, {
      hasExperience,
      atsKeywords,
    });
    const providerErrors = [];

    const tryGenerate = async (promptText) => {
      try {
        return await generateResumeWithGemini(promptText);
      } catch (geminiError) {
        providerErrors.push(summarizeProviderError("gemini", geminiError));
        if (geminiStrict) {
          throw new Error(`Gemini strict mode enabled. ${geminiError?.message || geminiError}`);
        }
      }

      try {
        return await generateResumeWithOpenAI(promptText);
      } catch (openAiError) {
        providerErrors.push(summarizeProviderError("openai", openAiError));
      }

      return null;
    };

    const aiResult = await tryGenerate(primaryPrompt);
    if (!aiResult) {
      const fallbackResume = buildFallbackResume(prompt, snapshot);
      const atsFallback = scoreResumeAts(fallbackResume, prompt, {
        requiredSections,
      });
      const recommendations = await generateAtsRecommendations({
        snapshot,
        sourcePrompt: prompt,
        resumeText: fallbackResume,
        ats: atsFallback,
        missingSections,
      });
      return res.json({
        resume: fallbackResume,
        provider: "fallback-template",
        atsScoreEstimate: atsFallback.score,
        atsChecks: atsFallback.checks,
        recommendations,
        qualityWarnings: [
          ...atsFallback.warnings,
          ...(missingSections.length
            ? [`Incomplete profile sections: ${missingSections.join(", ")}. Fill these for stronger personalization.`]
            : []),
        ],
        warning:
          "Gemini/OpenAI unavailable. Generated deterministic ATS-safe fallback resume.",
        errors: providerErrors,
      });
    }

    let resumeText = sanitizeResumeOutput(aiResult.text);
    let ats = scoreResumeAts(resumeText, prompt, { requiredSections });

    const enableSecondPass =
      String(process.env.GEMINI_SECOND_PASS || "false").toLowerCase() === "true";
    if (enableSecondPass && ats.score < 90) {
      const improvePrompt = `${primaryPrompt}

Improve ATS quality. Resolve weak points:
- ${[...ats.warnings, ...ats.checks].join("\n- ")}

Keep the same section order and stay under one-page style length.`;
      const improvedResult = await tryGenerate(improvePrompt);
      if (improvedResult) {
        const improvedText = sanitizeResumeOutput(improvedResult.text);
        const improvedScore = scoreResumeAts(improvedText, prompt, {
          requiredSections,
        });
        if (improvedScore.score >= ats.score) {
          resumeText = improvedText;
          ats = improvedScore;
        }
      }
    }

    const recommendations = await generateAtsRecommendations({
      snapshot,
      sourcePrompt: prompt,
      resumeText,
      ats,
      missingSections,
    });

    res.json({
      resume: resumeText,
      provider: aiResult.provider,
      atsScoreEstimate: ats.score,
      atsChecks: ats.checks,
      recommendations,
      qualityWarnings: [
        ...ats.warnings,
        ...(missingSections.length
          ? [`Incomplete profile sections: ${missingSections.join(", ")}. Fill these for stronger personalization.`]
          : []),
      ],
      errors: providerErrors,
    });
  } catch (error) {
    console.error("Failed to generate resume:", error?.message || error);
    const { prompt } = req.body || {};
    const promptText = typeof prompt === "string" ? prompt : "";
    const fallback = buildFallbackResume(promptText);
    const ats = scoreResumeAts(fallback, promptText);
    const recommendations = buildDeterministicAtsRecommendations({
      sourcePrompt: promptText,
      resumeText: fallback,
      ats,
    });
    res.json({
      resume: fallback,
      provider: "fallback-template",
      atsScoreEstimate: ats.score,
      atsChecks: ats.checks,
      recommendations,
      qualityWarnings: ats.warnings,
      error: error?.message || "Gemini generation failed",
      warning:
        "AI provider failed (key/quota/model/permissions issue). Returned ATS fallback resume.",
    });
  }
});

app.use((req, res) => {
  res.status(404).json({ error: "Route not found" });
});

app.use((err, req, res, next) => {
  console.error("Unhandled API error:", err);
  res.status(500).json({ error: "Internal server error" });
});

app.listen(port, host, () => {
  console.log(`API running on http://${host}:${port}`);
});

process.on("unhandledRejection", (error) => {
  console.error("Unhandled rejection:", error);
});

process.on("uncaughtException", (error) => {
  console.error("Uncaught exception:", error);
});
