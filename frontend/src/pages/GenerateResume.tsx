import { Form, Formik } from "formik";
import { useState, useEffect } from "react";
import FormikControl from "../forms/FormikControl";
import axios from "axios";
import Loading from "../components/Loading";
import { toast } from "react-hot-toast";
import { getApiErrorMessage } from "../lib/http";

type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "list"; items: string[] }
  | { type: "paragraph"; text: string };

const GenerateResume = () => {
  const splitByPipe = (value: string) => {
    const parts = value.split("|").map((v) => v.trim());
    if (parts.length < 2) return { left: value.trim(), right: "" };
    return {
      left: parts[0],
      right: parts.slice(1).join(" | "),
    };
  };

  const isDateRangeSegment = (value: string) =>
    /(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}.*(?:present|\d{4})/i.test(
      value.trim()
    ) || /\b\d{4}\b.*\b\d{4}\b/.test(value.trim());

  const splitProjectHeading = (value: string) => {
    const parts = value
      .split("|")
      .map((part) => part.trim())
      .filter(Boolean);

    if (parts.length <= 1) {
      return { title: value.trim(), meta: [] as string[], dates: "" };
    }

    const last = parts[parts.length - 1];
    const dates = isDateRangeSegment(last) ? last : "";
    const content = dates ? parts.slice(0, -1) : parts;

    return {
      title: content[0] || value.trim(),
      meta: content.slice(1),
      dates,
    };
  };

  const isProjectSection = (heading?: string) =>
    heading?.trim().toLowerCase() === "projects";

  const normalizeResumeMarkdown = (input: string) => {
    const lines = input.split("\n");
    const normalized: string[] = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      const next = (lines[i + 1] || "").trim();

      if (/^#\s*full name\s*$/i.test(line) && next) {
        normalized.push(`# ${next}`);
        i += 1;
        continue;
      }

      normalized.push(lines[i]);
    }

    return normalized.join("\n").trim();
  };
  const parseMarkdownBlocks = (markdown: string): MarkdownBlock[] => {
    const lines = markdown.split("\n");
    const blocks: MarkdownBlock[] = [];
    let listBuffer: string[] = [];
    let paragraphBuffer: string[] = [];

    const flushList = () => {
      if (listBuffer.length) {
        blocks.push({ type: "list", items: [...listBuffer] });
        listBuffer = [];
      }
    };

    const flushParagraph = () => {
      if (paragraphBuffer.length) {
        blocks.push({
          type: "paragraph",
          text: paragraphBuffer.join(" ").trim(),
        });
        paragraphBuffer = [];
      }
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        flushList();
        flushParagraph();
        continue;
      }

      const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
      if (headingMatch) {
        flushList();
        flushParagraph();
        blocks.push({
          type: "heading",
          level: headingMatch[1].length as 1 | 2 | 3,
          text: headingMatch[2].trim(),
        });
        continue;
      }

      const listMatch = line.match(/^[-*]\s+(.+)$/);
      if (listMatch) {
        flushParagraph();
        listBuffer.push(listMatch[1].trim());
        continue;
      }

      flushList();
      paragraphBuffer.push(line);
    }

    flushList();
    flushParagraph();
    return blocks;
  };

  const renderInline = (text: string) => {
    const chunks: Array<{ kind: "strong" | "em" | "code" | "text"; value: string }> =
      [];
    let cursor = 0;
    const tokenRegex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
    let match: RegExpExecArray | null;

    while ((match = tokenRegex.exec(text)) !== null) {
      if (match.index > cursor) {
        chunks.push({ kind: "text", value: text.slice(cursor, match.index) });
      }
      const token = match[0];
      if (token.startsWith("**")) {
        chunks.push({ kind: "strong", value: token.slice(2, -2) });
      } else if (token.startsWith("*")) {
        chunks.push({ kind: "em", value: token.slice(1, -1) });
      } else {
        chunks.push({ kind: "code", value: token.slice(1, -1) });
      }
      cursor = match.index + token.length;
    }

    if (cursor < text.length) {
      chunks.push({ kind: "text", value: text.slice(cursor) });
    }

    return chunks.map((chunk, idx) => {
      if (chunk.kind === "strong") {
        return (
          <strong key={`${chunk.kind}-${idx}`} className="font-semibold">
            {chunk.value}
          </strong>
        );
      }
      if (chunk.kind === "em") {
        return (
          <em key={`${chunk.kind}-${idx}`} className="italic">
            {chunk.value}
          </em>
        );
      }
      if (chunk.kind === "code") {
        return (
          <code
            key={`${chunk.kind}-${idx}`}
            className="rounded bg-slate-100 px-1.5 py-0.5 text-[0.85em]"
          >
            {chunk.value}
          </code>
        );
      }
      return <span key={`${chunk.kind}-${idx}`}>{chunk.value}</span>;
    });
  };

  const getContactType = (value: string) => {
    const raw = value.trim();
    const lower = raw.toLowerCase();
    if (lower.includes("@")) return "email";
    if (/^\+?\d[\d\s-]{7,}$/.test(raw)) return "phone";
    if (lower.includes("linkedin")) return "linkedin";
    if (lower.includes("github")) return "github";
    return "other";
  };

  const renderContactIcon = (value: string) => {
    const type = getContactType(value);
    const baseClass = "inline-flex items-center justify-center text-slate-900";
    if (type === "phone") {
      return (
        <svg viewBox="0 0 24 24" className={`${baseClass} w-3.5 h-3.5`} fill="currentColor">
          <path d="M2.25 4.5A2.25 2.25 0 014.5 2.25h2.1a1.5 1.5 0 011.43 1.02l.82 2.45a1.5 1.5 0 01-.36 1.55l-1.2 1.2a13.5 13.5 0 006.06 6.06l1.2-1.2a1.5 1.5 0 011.55-.36l2.45.82A1.5 1.5 0 0119.5 15.3v2.1a2.25 2.25 0 01-2.25 2.25h-.75C8.96 19.65 2.25 12.94 2.25 4.5z" />
        </svg>
      );
    }
    if (type === "email") {
      return (
        <svg viewBox="0 0 24 24" className={`${baseClass} w-3.5 h-3.5`} fill="currentColor">
          <path d="M1.5 6.75A2.25 2.25 0 013.75 4.5h16.5A2.25 2.25 0 0122.5 6.75v10.5a2.25 2.25 0 01-2.25 2.25H3.75A2.25 2.25 0 011.5 17.25V6.75zm2.06-.75L12 11.15 20.44 6H3.56z" />
        </svg>
      );
    }
    if (type === "linkedin") {
      return (
        <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-[2px] bg-slate-900 text-[9px] font-bold leading-none text-white">
          in
        </span>
      );
    }
    if (type === "github") {
      return (
        <svg viewBox="0 0 24 24" className={`${baseClass} w-3.5 h-3.5`} fill="currentColor">
          <path d="M12 2.25a9.75 9.75 0 00-3.08 19.01c.49.09.67-.21.67-.47 0-.24-.01-1.02-.01-1.84-2.73.59-3.3-1.16-3.3-1.16-.45-1.13-1.09-1.43-1.09-1.43-.9-.61.06-.6.06-.6 1 .07 1.53 1.03 1.53 1.03.88 1.5 2.32 1.07 2.88.82.09-.64.35-1.07.63-1.31-2.18-.25-4.47-1.1-4.47-4.88 0-1.08.38-1.96 1.02-2.66-.1-.25-.44-1.28.1-2.67 0 0 .84-.27 2.75 1.01a9.55 9.55 0 015.01 0c1.91-1.28 2.75-1.01 2.75-1.01.54 1.39.2 2.42.1 2.67.64.7 1.02 1.58 1.02 2.66 0 3.8-2.29 4.62-4.48 4.87.36.31.67.91.67 1.85 0 1.33-.01 2.4-.01 2.72 0 .26.18.57.68.47A9.75 9.75 0 0012 2.25z" />
        </svg>
      );
    }
    return null;
  };

  const getContactDisplayText = (value: string) => {
    const type = getContactType(value);
    if (type === "linkedin") return "LinkedIn";
    if (type === "github") return "GitHub";
    return value;
  };

  const [resume, setResume] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [provider, setProvider] = useState("");
  const [atsScoreEstimate, setAtsScoreEstimate] = useState<number | null>(null);
  const [qualityWarnings, setQualityWarnings] = useState<string[]>([]);
  const [recommendations, setRecommendations] = useState<string[]>([]);
  const [activePrompt, setActivePrompt] = useState("");
  // Load resume from local storage on initial render
  useEffect(() => {
    const savedResume = localStorage.getItem("resume");
    if (savedResume) {
      setResume(savedResume);
    }
  }, []);
  const initialValues = {
    prompt: "",
  };
  const onSubmit = async (values: any, onSubmitProps: any) => {
    try {
      setIsLoading(true);
      const response = await axios.post("/generate-resume", values);
      const {
        resume,
        provider,
        atsScoreEstimate,
        warning,
        qualityWarnings,
        recommendations,
        errors,
      } =
        response.data;
      setResume(resume);
      setProvider(provider || "");
      setAtsScoreEstimate(
        typeof atsScoreEstimate === "number" ? atsScoreEstimate : null
      );
      setQualityWarnings(Array.isArray(qualityWarnings) ? qualityWarnings : []);
      setRecommendations(Array.isArray(recommendations) ? recommendations : []);
      setActivePrompt(values.prompt || "");
      onSubmitProps.resetForm();
      // Save resume to local storage
      localStorage.setItem("resume", resume);
      if (warning && (provider || "") !== "fallback-template") {
        const firstProviderError =
          Array.isArray(errors) && errors.length ? String(errors[0]) : "";
        toast(firstProviderError ? `${warning} (${firstProviderError})` : warning);
      }
      // console.log('Resume saved to local storage');
    } catch (e) {
      console.log("Failed to generate resume:", e);
      toast.error(getApiErrorMessage(e) || "Failed to generate resume");
    } finally {
      setIsLoading(false);
    }
  };
  // console.log(resume)
  const parsedBlocks = parseMarkdownBlocks(normalizeResumeMarkdown(resume || ""));
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(resume);
      toast.success("Resume copied to clipboard");
    } catch {
      toast.error("Could not copy resume");
    }
  };

  const handleDownloadMarkdown = () => {
    const blob = new Blob([resume], { type: "text/markdown;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "ats-friendly-resume-2026.md";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(link.href);
  };

  return (
    <div className="bg-slate-100 w-full min-h-screen py-8 h-full">
      <Formik initialValues={initialValues} onSubmit={onSubmit}>
        <Form className="mt-20 px-5 py-6 max-w-7xl mx-auto">
          <p className="mb-3 text-sm text-slate-700">
            This generator uses your saved profile sections (personal, experience, education, skills, projects, certifications) and optimizes them for your target role.
          </p>
          <FormikControl
            control="textarea"
            name="prompt"
            label="Prompt"
            placeholder="Example: Build an ATS-friendly resume for Java Full Stack Developer (Spring Boot, React, Microservices, MySQL), highlight backend API ownership and measurable impact."
          />
          <div className="button">
            <button
              className="text-slate-200 uppercase text-sm"
              type="submit"
            >
              Generate
            </button>
          </div>
        </Form>
        {/* <div></div> */}
        {/* Helloo */}
      </Formik>
      {isLoading ? (
        <div className="flex items-center h-screen justify-center w-full">
          {" "}
          <Loading />
        </div>
      ) : (
        resume && (
          <div className="max-w-5xl mx-auto px-4">
            <div className="mb-4 flex flex-wrap gap-2 text-xs">
              {provider ? (
                <span className="rounded-full bg-slate-200 px-3 py-1 text-slate-700">
                  Provider: {provider}
                </span>
              ) : null}
              {typeof atsScoreEstimate === "number" ? (
                <span className="rounded-full bg-emerald-100 px-3 py-1 text-emerald-700">
                  ATS Estimate: {atsScoreEstimate}/100
                </span>
              ) : null}
              {activePrompt ? (
                <span className="rounded-full bg-blue-100 px-3 py-1 text-blue-700">
                  Targeted for: {activePrompt.slice(0, 90)}
                  {activePrompt.length > 90 ? "..." : ""}
                </span>
              ) : null}
            </div>
            {qualityWarnings.length > 0 && (
              <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">
                {qualityWarnings.join(" | ")}
              </div>
            )}
            {recommendations.length > 0 && (
              <div className="mb-4 rounded-lg border border-blue-200 bg-blue-50 p-4">
                <h3 className="mb-2 text-sm font-semibold text-slate-900">
                  ATS Improvement Recommendations
                </h3>
                <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                  {recommendations.map((item, index) => (
                    <li key={`recommendation-${index}`}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className="mb-4 flex gap-2">
              <button
                type="button"
                onClick={handleCopy}
                className="rounded bg-slate-800 px-3 py-1.5 text-xs text-white hover:bg-slate-900"
              >
                Copy Markdown
              </button>
              <button
                type="button"
                onClick={handleDownloadMarkdown}
                className="rounded bg-blue-700 px-3 py-1.5 text-xs text-white hover:bg-blue-800"
              >
                Download .md
              </button>
            </div>
            <article className="mx-auto w-full max-w-[820px] rounded-lg border border-slate-300 bg-white px-9 py-10 text-slate-900 shadow-md">
              {parsedBlocks.map((block, index) => {
                if (block.type === "heading") {
                  const normalizedHeading = block.text.trim().toLowerCase();
                  const previousHeading = parsedBlocks
                    .slice(0, index)
                    .reverse()
                    .find((b) => b.type === "heading" && b.level === 2) as
                    | { type: "heading"; level: 2; text: string }
                    | undefined;
                  const inEducationSection =
                    previousHeading?.text.trim().toLowerCase() === "education";
                  const inProjectsSection = isProjectSection(previousHeading?.text);

                  if (normalizedHeading === "contact information") {
                    return null;
                  }

                  if (inEducationSection && block.level === 3) {
                    const { left, right } = splitByPipe(block.text);
                    return (
                      <div
                        key={`edu-h-${index}`}
                        className="mt-2 flex items-baseline justify-between gap-4 text-[15px] font-serif"
                      >
                        <h3 className="font-bold">{renderInline(left)}</h3>
                        {right ? <span className="text-[13px]">{renderInline(right)}</span> : null}
                      </div>
                    );
                  }

                  if (inProjectsSection && block.level === 3) {
                    const { title, dates } = splitProjectHeading(block.text);
                    return (
                      <div
                        key={`project-h-${index}`}
                        className="mt-4 flex items-baseline justify-between gap-4 font-serif"
                      >
                        <div className="min-w-0 text-[17px] leading-tight">
                          <span className="mr-2 align-middle text-[18px]">•</span>
                          <span className="font-bold">{renderInline(title)}</span>
                        </div>
                        {dates ? (
                          <span className="shrink-0 text-[13px] text-slate-700">
                            {renderInline(dates)}
                          </span>
                        ) : null}
                      </div>
                    );
                  }

                  const headingClass =
                    block.level === 1
                      ? "text-center text-[42px] font-bold leading-tight tracking-wide text-slate-950 font-serif"
                      : "text-[18px] font-semibold uppercase tracking-wide text-slate-900 mt-6 border-b border-slate-600 pb-1 font-serif";
                  const finalClass =
                    block.level === 3
                      ? "text-[16px] font-semibold text-slate-900 mt-3 font-serif"
                      : headingClass;
                  const Tag = block.level === 1 ? "h1" : block.level === 2 ? "h2" : "h3";
                  return (
                    <Tag key={`h-${index}`} className={finalClass}>
                      {renderInline(block.text)}
                    </Tag>
                  );
                }
                if (block.type === "list") {
                  const previousHeading = parsedBlocks
                    .slice(0, index)
                    .reverse()
                    .find((b) => b.type === "heading" && b.level === 2) as
                    | { type: "heading"; level: 2; text: string }
                    | undefined;
                  const inEducationSection =
                    previousHeading?.text.trim().toLowerCase() === "education";
                  const inProjectsSection = isProjectSection(previousHeading?.text);
                  if (inEducationSection) {
                    return (
                      <div key={`edu-list-${index}`} className="my-1 space-y-1">
                        {block.items.map((item, itemIndex) => {
                          const { left, right } = splitByPipe(item);
                          return (
                            <div
                              key={`edu-item-${index}-${itemIndex}`}
                              className="flex items-baseline justify-between gap-4 text-[14px] font-serif italic"
                            >
                              <span>{renderInline(left)}</span>
                              {right ? <span className="text-[13px] not-italic">{renderInline(right)}</span> : null}
                            </div>
                          );
                        })}
                      </div>
                    );
                  }
                  if (inProjectsSection) {
                    return (
                      <ul
                        key={`project-list-${index}`}
                        className="my-1 ml-10 list-[circle] pl-4 text-[14px] leading-6 font-serif"
                      >
                        {block.items.map((item, itemIndex) => (
                          <li key={`project-li-${index}-${itemIndex}`}>{renderInline(item)}</li>
                        ))}
                      </ul>
                    );
                  }
                  return (
                    <ul
                      key={`list-${index}`}
                      className="my-2 list-disc pl-5 text-[14px] leading-6 font-serif"
                    >
                      {block.items.map((item, itemIndex) => (
                        <li key={`li-${index}-${itemIndex}`}>{renderInline(item)}</li>
                      ))}
                    </ul>
                  );
                }
                const prevBlock = parsedBlocks[index - 1];
                const isContactLine =
                  prevBlock?.type === "heading" &&
                  prevBlock.text.trim().toLowerCase() === "contact information";
                const previousHeading = parsedBlocks
                  .slice(0, index)
                  .reverse()
                  .find((b) => b.type === "heading" && b.level === 2) as
                  | { type: "heading"; level: 2; text: string }
                  | undefined;
                const inEducationSection =
                  previousHeading?.text.trim().toLowerCase() === "education";
                const inProjectsSection = isProjectSection(previousHeading?.text);
                if (isContactLine) {
                  const parts = block.text
                    .split("|")
                    .map((part) => part.trim())
                    .filter(Boolean)
                    .filter((part) => {
                      const lower = part.toLowerCase();
                      return (
                        /\+?\d[\d\s-]{6,}/.test(lower) ||
                        lower.includes("@") ||
                        lower.includes("linkedin") ||
                        lower.includes("github")
                      );
                    });
                  return (
                    <p
                      key={`p-${index}`}
                      className="mt-2 mb-4 flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-[14px] leading-6 font-serif"
                    >
                      {parts.map((part, partIndex) => (
                        <span key={`contact-${partIndex}`} className="inline-flex items-center gap-1.5">
                          {renderContactIcon(part) ? (
                            <span className="text-[12px] font-semibold text-slate-900">
                              {renderContactIcon(part)}
                            </span>
                          ) : null}
                          {part.toLowerCase().includes("linkedin") ||
                          part.toLowerCase().includes("github") ? (
                            <span className="text-blue-700">
                              {getContactDisplayText(part)}
                            </span>
                          ) : (
                            <span>{renderInline(getContactDisplayText(part))}</span>
                          )}
                        </span>
                      ))}
                    </p>
                  );
                }
                if (inEducationSection) {
                  const { left, right } = splitByPipe(block.text);
                  return (
                    <div
                      key={`edu-p-${index}`}
                      className="my-1 flex items-baseline justify-between gap-4 text-[14px] font-serif italic"
                    >
                      <span>{renderInline(left)}</span>
                      {right ? <span className="text-[13px] not-italic">{renderInline(right)}</span> : null}
                    </div>
                  );
                }
                if (
                  inProjectsSection &&
                  (/^technologies(?:\s+used)?\s*:/i.test(block.text) ||
                    (/^\*.*\*$/.test(block.text) && /technologies/i.test(block.text)))
                ) {
                  const cleanText = block.text.replace(/^\*/, "").replace(/\*$/, "");
                  return (
                    <p
                      key={`project-tech-${index}`}
                      className="my-1 ml-7 text-[13px] italic text-slate-800 font-serif"
                    >
                      {renderInline(cleanText)}
                    </p>
                  );
                }
                return (
                  <p
                    key={`p-${index}`}
                    className="my-2 text-[14px] leading-6 font-serif"
                  >
                    {renderInline(block.text)}
                  </p>
                );
              })}
            </article>
          </div>
        )
      )}
      {/* {resume} */}
    </div>
  );
};

export default GenerateResume;


