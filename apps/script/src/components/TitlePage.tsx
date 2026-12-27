"use client";

import React from "react";

export interface TitlePageData {
    title: string;
    author: string;
    basedOn?: string;
    epigraph?: string;
    contact?: string;
    draftInfo?: string;
}

interface TitlePageProps {
    data: TitlePageData;
    onChange: (updates: Partial<TitlePageData>) => void;
    isContinuous: boolean;
    theme?: "dark" | "light";
    readOnly?: boolean;
}

export function TitlePage({ data, onChange, isContinuous, theme = "dark", readOnly = false }: TitlePageProps) {
    const isLight = theme === "light";

    return (
        <section
            aria-label="Title page"
            className={`screenplay-title-page select-text flex flex-col justify-between w-full ${
                isLight ? "text-neutral-900" : "text-[#e2e8f0]"
            } ${isContinuous ? "max-w-[6in] mx-auto py-6 sm:py-10 min-h-[220px] sm:min-h-[380px]" : "min-h-[8.8in]"}`}
            style={{ fontFamily: "var(--courier-font)" }}
        >
            <div className={isContinuous ? "h-4 sm:h-6" : "h-16"} />

            <div className="text-center space-y-3 sm:space-y-4 my-auto">
                <input
                    type="text"
                    value={data.title}
                    readOnly={readOnly}
                    placeholder="UNTITLED SCREENPLAY"
                    onChange={(e) => !readOnly && onChange({ title: e.target.value.toUpperCase() })}
                    aria-label="Title page: Title"
                    className={`w-full bg-transparent text-center font-bold text-xl sm:text-2xl tracking-widest uppercase placeholder:opacity-35 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] rounded-sm border-none py-1 ${
                        isLight ? "text-neutral-900 placeholder:text-neutral-500" : "text-[#e2e8f0] placeholder:text-zinc-500"
                    } ${readOnly ? "cursor-default" : ""}`}
                    style={{ fontFamily: "var(--courier-font)" }}
                />

                {(data.author || !readOnly) && (
                    <div className={`text-xs italic ${isLight ? "text-neutral-600" : "text-zinc-400"}`}>Written by</div>
                )}

                <input
                    type="text"
                    value={data.author}
                    readOnly={readOnly}
                    placeholder={readOnly ? "" : "Writer Name"}
                    onChange={(e) => !readOnly && onChange({ author: e.target.value })}
                    aria-label="Title page: Writer"
                    className={`w-full bg-transparent text-center text-sm font-semibold tracking-wider placeholder:opacity-35 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] rounded-sm border-none py-1 ${
                        isLight ? "text-neutral-900 placeholder:text-neutral-500" : "text-[#e2e8f0] placeholder:text-zinc-500"
                    } ${readOnly ? "cursor-default" : ""}`}
                    style={{ fontFamily: "var(--courier-font)" }}
                />

                <input
                    type="text"
                    value={data.basedOn || ""}
                    readOnly={readOnly}
                    placeholder={readOnly ? "" : "Based on (optional)"}
                    onChange={(e) => !readOnly && onChange({ basedOn: e.target.value })}
                    aria-label="Title page: Based on"
                    className={`w-full bg-transparent text-center text-xs placeholder:opacity-35 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] rounded-sm border-none py-1 ${
                        isLight ? "text-neutral-600 placeholder:text-neutral-500" : "text-zinc-400 placeholder:text-zinc-500"
                    } ${readOnly ? "cursor-default" : ""}`}
                    style={{ fontFamily: "var(--courier-font)" }}
                />

                {(data.epigraph || !readOnly) && (
                    <div className="pt-6">
                        <input
                            type="text"
                            value={data.epigraph || ""}
                            readOnly={readOnly}
                            placeholder={readOnly ? "" : "Epigraph quote (optional)"}
                            onChange={(e) => !readOnly && onChange({ epigraph: e.target.value })}
                            aria-label="Title page: Epigraph"
                            className={`w-full max-w-md mx-auto bg-transparent text-center text-[11px] italic placeholder:opacity-35 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] rounded-sm border-none py-1 ${
                                isLight ? "text-neutral-600 placeholder:text-neutral-500" : "text-zinc-400 placeholder:text-zinc-500"
                            } ${readOnly ? "cursor-default" : ""}`}
                            style={{ fontFamily: "var(--courier-font)" }}
                        />
                    </div>
                )}
            </div>

            <div
                className={`flex items-end justify-between ${isContinuous ? "pt-6 sm:pt-12" : "pt-12"} text-[11px] leading-relaxed ${
                    isLight ? "text-neutral-600" : "text-zinc-400"
                }`}
            >
                <div className="w-1/2 pr-4">
                    <textarea
                        rows={3}
                        value={data.contact || ""}
                        readOnly={readOnly}
                        placeholder={readOnly ? "" : "Contact"}
                        onChange={(e) => !readOnly && onChange({ contact: e.target.value })}
                        aria-label="Title page: Contact"
                        className={`w-full bg-transparent resize-none placeholder:opacity-35 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] rounded-sm border-none p-0 text-[11px] ${
                            isLight ? "text-neutral-700 placeholder:text-neutral-500" : "text-zinc-300 placeholder:text-zinc-500"
                        } ${readOnly ? "cursor-default" : ""}`}
                        style={{ fontFamily: "var(--courier-font)" }}
                    />
                </div>

                <div className="text-right w-1/2 pl-4">
                    <input
                        type="text"
                        value={data.draftInfo || ""}
                        readOnly={readOnly}
                        placeholder={readOnly ? "" : "Draft / Date"}
                        onChange={(e) => !readOnly && onChange({ draftInfo: e.target.value })}
                        aria-label="Title page: Draft or date"
                        className={`w-full bg-transparent text-right placeholder:opacity-35 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] rounded-sm border-none py-1 text-[11px] ${
                            isLight ? "text-neutral-700 placeholder:text-neutral-500" : "text-zinc-300 placeholder:text-zinc-500"
                        } ${readOnly ? "cursor-default" : ""}`}
                        style={{ fontFamily: "var(--courier-font)" }}
                    />
                </div>
            </div>
        </section>
    );
}
