import { FeedbackOutcome, FeedbackSurveyStatus, type FeedbackSurveyDto } from "@platform/contracts";
import { ButtonStyle, MessageFlags } from "discord.js";
import {
    Accent,
    actionButton,
    brandedPanel,
    card,
    divider,
    plain,
    pluralize,
    when,
    type CardBlock,
    type TopLevelComponent,
    type V2Attachment,
    type V2Message
} from "../Discord/Ui.js";

const defaultWebAppUrl = "https://dev-app.projectstairway.net";

function baseUrl(webAppUrl?: string): string {
    return (webAppUrl ?? defaultWebAppUrl).replace(/\/+$/u, "");
}

export const feedbackAnswerPrefix = "fbk";
export const feedbackFormPrefix = "fbkform";

export interface CheckInPayload {
    readonly flags: number;
    readonly components: TopLevelComponent[];
    readonly allowedMentions: { readonly parse: []; readonly roles: string[] };
    readonly files?: readonly V2Attachment[];
}

export function checkInMessage(survey: FeedbackSurveyDto, pingCrew: boolean): CheckInPayload {
    const isOpen = survey.status === FeedbackSurveyStatus.Open;
    const blocks: CardBlock[] = [`## Crew Check-in - ${plain(survey.title, 80)}`];
    if (survey.intro.trim().length > 0) {
        blocks.push(survey.intro.trim());
    }
    blocks.push(
        `How is <@${survey.supervisor.discordId}> doing as your supervisor? This takes about a minute.`,
        "Answering is **optional and anonymous**. Only project leadership reads the answers, and they are never shared with your supervisor.",
        isOpen ? `-# Open until ${when(survey.closesAt, "f")}. You can change your answers until then.` : null
    );
    if (!isOpen) {
        blocks.push(divider(), `-# This check-in has closed with ${pluralize(survey.responseCount, "response")}. Thank you.`);
    }
    if (pingCrew && isOpen && survey.crewRoleIds.length > 0) {
        blocks.push(`-# ${survey.crewRoleIds.map((id) => `<@&${id}>`).join(" ")}`);
    }
    const { container, files } = brandedPanel(isOpen ? Accent.Cyan : Accent.Slate, blocks, {
        actions: [
            actionButton(`${feedbackAnswerPrefix}:${survey.id}`, isOpen ? "Answer the check-in" : "Closed", ButtonStyle.Primary, !isOpen)
        ]
    });
    return {
        flags: MessageFlags.IsComponentsV2,
        components: [container],
        ...(files.length > 0 ? { files } : {}),
        allowedMentions: { parse: [], roles: pingCrew && isOpen ? [...survey.crewRoleIds] : [] }
    };
}

export function outcomeMessage(survey: FeedbackSurveyDto, webAppUrl?: string): V2Message | null {
    if (survey.outcomeMessage === null || survey.outcomeMessage.trim().length === 0) {
        return null;
    }
    const base = baseUrl(webAppUrl);
    const isMitigation = survey.outcome === FeedbackOutcome.Mitigation;
    return card(
        isMitigation ? Accent.Amber : Accent.Emerald,
        [
            isMitigation
                ? `## Next Steps from Leadership - ${plain(survey.title, 80)}`
                : `## Leadership Check-in Note - ${plain(survey.title, 80)}`,
            survey.outcomeMessage.trim(),
            isMitigation
                ? "-# These steps come from your crew's latest check-in. Individual answers stay private. Reach out to leadership with any questions."
                : "-# Based on your crew's latest check-in."
        ],
        {
            link: { label: "Open Check-ins", url: `${base}/studio/feedback/${encodeURIComponent(survey.id)}` }
        }
    );
}
