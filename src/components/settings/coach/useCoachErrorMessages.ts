import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { CoachError } from "@/bindings";

/** One sentence per native Coach error, for every place that reports one. */
export function useCoachErrorMessages(): Record<CoachError, string> {
    const { t } = useTranslation();
    return useMemo(
        () => ({
            unavailable: t("Coach.Error.Unavailable"),
            notFound: t("Coach.Error.NotFound"),
            invalidInput: t("Coach.Error.InvalidInput"),
            invalidAddressFormat: t("Coach.Error.InvalidAddressFormat"),
            invalidAddressCredentials: t("Coach.Error.InvalidAddressCredentials"),
            invalidAddressScheme: t("Coach.Error.InvalidAddressScheme"),
            keyRequired: t("Coach.Error.KeyRequired"),
            tooManyConnections: t("Coach.Error.TooManyConnections"),
            needsRepair: t("Coach.Error.NeedsRepair"),
            keyRejected: t("Coach.Error.KeyRejected"),
            storage: t("Coach.Error.Storage"),
            network: t("Coach.Error.Network"),
            rateLimited: t("Coach.Error.RateLimited"),
            providerFailure: t("Coach.Error.ProviderFailure"),
            providerTimeout: t("Coach.Error.ProviderTimeout"),
            providerOverloaded: t("Coach.Error.ProviderOverloaded"),
            requestTooLong: t("Coach.Error.RequestTooLong"),
            busy: t("Coach.Error.Busy"),
            engineFailed: t("Coach.Error.EngineFailed"),
            modelUnavailable: t("Coach.Error.ModelUnavailable"),
            noFunctionCalling: t("Coach.Error.NoFunctionCalling"),
            effortRejected: t("Coach.Error.EffortRejected"),
            answerCutOff: t("Coach.Error.AnswerCutOff"),
            contentFiltered: t("Coach.Error.ContentFiltered"),
            emptyAnswer: t("Coach.Error.EmptyAnswer"),
            limitExceeded: t("Coach.Error.LimitExceeded"),
            cancelled: t("Coach.Error.Cancelled"),
            signInAgain: t("Coach.Error.SignInAgain"),
            signInFailed: t("Coach.Error.SignInFailed"),
            subscriptionNotEligible: t("Coach.Error.SubscriptionNotEligible"),
            chatGptSignInRefused: t("Coach.Error.ChatGptSignInRefused"),
            usageLimitReached: t("Coach.Error.UsageLimitReached"),
            creditsExhausted: t("Coach.Error.CreditsExhausted"),
            photoUnreadable: t("Coach.Error.PhotoUnreadable"),
            photoStorage: t("Coach.Error.PhotoStorage"),
            clipboardEmpty: t("Coach.Error.ClipboardEmpty"),
            imagesUnsupported: t("Coach.Error.ImagesUnsupported"),
            scoresheetUnreadable: t("Coach.Error.ScoresheetUnreadable"),
            positionUnreadable: t("Coach.Error.PositionUnreadable"),
            bookMovesUnreadable: t("Book.Error.MovesUnreadable"),
            documentUnsupported: t("Coach.Error.DocumentUnsupported"),
            documentTooLarge: t("Coach.Error.DocumentTooLarge"),
            documentUnreadable: t("Coach.Error.DocumentUnreadable"),
            proposalsUnreadable: t("Coach.Error.ProposalsUnreadable"),
            materialEmpty: t("Coach.Error.MaterialEmpty"),
            materialNoText: t("Coach.Error.MaterialNoText"),
            materialStoreFull: t("Coach.Error.MaterialStoreFull"),
            conflict: t("Coach.Notebook.Error.Conflict"),
            practiceSessionUnreadable: t("Coach.Error.PracticeSessionUnreadable"),
        }),
        [t],
    );
}

/**
 * One sentence per native error code for the Assistant. Codes whose Coach wording names the Coach,
 * the engine or the connection form get Assistant-specific wording; the others are shared.
 */
export function useAssistantErrorMessages(): Record<CoachError, string> {
    const { t } = useTranslation();
    const coach = useCoachErrorMessages();
    return useMemo(
        () => ({
            ...coach,
            busy: t("Assistant.Error.Busy"),
            limitExceeded: t("Assistant.Error.LimitExceeded"),
            unavailable: t("Assistant.Error.Unavailable"),
            invalidInput: t("Assistant.Error.InvalidInput"),
            noFunctionCalling: t("Assistant.Error.NoFunctionCalling"),
            engineFailed: t("Assistant.Error.EngineFailed"),
            imagesUnsupported: t("Picture.Error.ImagesUnsupported"),
        }),
        [coach, t],
    );
}

/**
 * One sentence per native error code for scoresheet photo import. Reused codes whose Coach wording
 * does not fit photo reading get scoresheet-specific wording; the rest inherit from the Coach.
 */
export function useScoresheetErrorMessages(): Record<CoachError, string> {
    const { t } = useTranslation();
    const coach = useCoachErrorMessages();
    return useMemo(
        () => ({
            ...coach,
            busy: t("Scoresheet.Error.Busy"),
            limitExceeded: t("Scoresheet.Error.LimitExceeded"),
            unavailable: t("Scoresheet.Error.Unavailable"),
            invalidInput: t("Scoresheet.Error.InvalidInput"),
        }),
        [coach, t],
    );
}

/**
 * One sentence per native error code for a picture read by the model (a board picture in the
 * lesson dialog; plan 5c's document pictures). Codes whose Coach wording speaks of a PDF, the
 * connection form, a question or the Coach get picture wording; the rest inherit from the Coach.
 */
export function usePictureErrorMessages(): Record<CoachError, string> {
    const { t } = useTranslation();
    const coach = useCoachErrorMessages();
    return useMemo(
        () => ({
            ...coach,
            positionUnreadable: t("Picture.Error.PositionUnreadable"),
            imagesUnsupported: t("Picture.Error.ImagesUnsupported"),
            photoUnreadable: t("Picture.Error.PhotoUnreadable"),
            clipboardEmpty: t("Picture.Error.ClipboardEmpty"),
            invalidInput: t("Picture.Error.InvalidInput"),
            busy: t("Picture.Error.Busy"),
            limitExceeded: t("Picture.Error.LimitExceeded"),
            unavailable: t("Picture.Error.Unavailable"),
        }),
        [coach, t],
    );
}

/**
 * One sentence per native error code for an AI reading in a chess book's diagram dialog: the
 * picture texts, except where they ask to paste or choose the picture again.
 */
export function useBookPictureErrorMessages(): Record<CoachError, string> {
    const { t } = useTranslation();
    const picture = usePictureErrorMessages();
    return useMemo(
        () => ({ ...picture, invalidInput: t("Book.Error.InvalidInput") }),
        [picture, t],
    );
}

/**
 * One sentence per native error code for reading the position of a picture of an imported
 * document on the import's review (plan 5c, V3): the picture texts, except where they speak of the
 * lesson dialog's position field or of pasting and choosing a picture.
 */
export function useImportPictureErrorMessages(): Record<CoachError, string> {
    const { t } = useTranslation();
    const picture = usePictureErrorMessages();
    return useMemo(
        () => ({
            ...picture,
            positionUnreadable: t("Coach.Import.Picture.Error.PositionUnreadable"),
            invalidInput: t("Coach.Import.Picture.Error.InvalidInput"),
        }),
        [picture, t],
    );
}

/**
 * One sentence per native error code for the personal Coach frame (C5).
 * Codes whose shared Coach wording speaks of a key or of the engine get personal-coach wording.
 */
export function usePersonalCoachErrorMessages(): Record<CoachError, string> {
    const { t } = useTranslation();
    const coach = useCoachErrorMessages();
    return useMemo(
        () => ({
            ...coach,
            invalidInput: t("PersonalCoach.Error.InvalidInput"),
            noFunctionCalling: t("PersonalCoach.Error.NoFunctionCalling"),
            // A question's pictures the model cannot read: choose another model.
            imagesUnsupported: t("Picture.Error.ImagesUnsupported"),
        }),
        [coach, t],
    );
}

/**
 * One sentence per native error code for a notes import (Coach 5a). Codes whose shared Coach
 * wording speaks of a question, the engine, a tab's turn or the Coach's answer get import wording;
 * the connection gate keeps the shared texts.
 */
export function useImportErrorMessages(): Record<CoachError, string> {
    const { t } = useTranslation();
    const coach = useCoachErrorMessages();
    return useMemo(
        () => ({
            ...coach,
            invalidInput: t("Coach.Import.Error.InvalidInput"),
            noFunctionCalling: t("Coach.Import.Error.NoFunctionCalling"),
            busy: t("Coach.Import.Error.Busy"),
            limitExceeded: t("Coach.Import.Error.LimitExceeded"),
            proposalsUnreadable: t("Coach.Import.Error.ProposalsUnreadable"),
        }),
        [coach, t],
    );
}

/**
 * One sentence per native error code for game notes from annotated games (Coach 5b). It shares
 * the notes import's texts for `noFunctionCalling` and `busy`; `invalidInput`, `limitExceeded`
 * and `proposalsUnreadable` speak of a game.
 */
export function useGameImportErrorMessages(): Record<CoachError, string> {
    const { t } = useTranslation();
    const coach = useCoachErrorMessages();
    return useMemo(
        () => ({
            ...coach,
            invalidInput: t("Coach.GameImport.Error.InvalidInput"),
            noFunctionCalling: t("Coach.Import.Error.NoFunctionCalling"),
            busy: t("Coach.Import.Error.Busy"),
            limitExceeded: t("Coach.GameImport.Error.LimitExceeded"),
            proposalsUnreadable: t("Coach.GameImport.Error.ProposalsUnreadable"),
        }),
        [coach, t],
    );
}

/**
 * One sentence per native error code for a file attached to a training material (Coach step 6).
 * Codes whose shared wording speaks of a connection, the keyring, the Coach being busy, an import
 * or three file endings get material-file wording; `providerFailure`, the boundary's fallback for
 * an answer outside the vocabulary, reads as a file that could not be attached.
 */
export function useMaterialFileErrorMessages(): Record<CoachError, string> {
    const { t } = useTranslation();
    const coach = useCoachErrorMessages();
    return useMemo(
        () => ({
            ...coach,
            unavailable: t("Coach.Training.Materials.File.Error.Unavailable"),
            invalidInput: t("Coach.Training.Materials.File.Error.Failed"),
            providerFailure: t("Coach.Training.Materials.File.Error.Failed"),
            notFound: t("Coach.Training.Materials.File.Error.NotFound"),
            busy: t("Coach.Training.Materials.File.Error.Busy"),
            storage: t("Coach.Training.Materials.File.Error.Storage"),
            documentUnsupported: t("Coach.Training.Materials.File.Error.Unsupported"),
            documentTooLarge: t("Coach.Training.Materials.File.Error.TooLarge"),
        }),
        [coach, t],
    );
}
