//! The closed error vocabulary of the Coach. Only these codes cross to the renderer; provider
//! bodies and native causes stay in the native log.

use serde::Serialize;
use specta::Type;

use crate::infra::sign_in_attempts::AttemptError;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CoachError {
    /// The Coach is switched off in this build.
    Unavailable,
    /// The connection does not exist (any more).
    NotFound,
    /// A label, key or other input is outside its bounds.
    InvalidInput,
    /// The address is not a URL, or too long.
    InvalidAddressFormat,
    /// The address carries user info, a query or a fragment.
    InvalidAddressCredentials,
    /// Not `https` to a public host, and not `http` to this machine or the home network.
    InvalidAddressScheme,
    /// The address moved to another host, so the key has to be entered again.
    KeyRequired,
    TooManyConnections,
    /// The stored connection cannot be read; it has to be entered again or removed.
    NeedsRepair,
    /// The provider refused the key.
    KeyRejected,
    Storage,
    Network,
    RateLimited,
    ProviderFailure,
    /// The provider, or a gateway in front of it, did not answer in time.
    ProviderTimeout,
    /// The provider is overloaded for the moment and asks to try again later.
    ProviderOverloaded,
    /// The request does not fit the model's context window, or is too large for the service.
    RequestTooLong,
    /// This tab already runs a turn, or too many turns run at once.
    Busy,
    /// The engine could not be started, crashed, or gave no result in time.
    EngineFailed,
    /// The provider does not know the chosen model.
    ModelUnavailable,
    /// The model cannot call tools, so it cannot ground its answer in the engine.
    NoFunctionCalling,
    /// The provider refused the chosen effort level.
    EffortRejected,
    /// The provider ended the answer at its length limit.
    AnswerCutOff,
    ContentFiltered,
    /// The model ended its answer without a word, also after another try where one was left.
    EmptyAnswer,
    /// A bound of the turn was exceeded: rounds, text size, argument size or the deadline.
    LimitExceeded,
    Cancelled,
    /// The provider ended the sign-in of this connection: the user has to sign in again.
    SignInAgain,
    /// A sign-in was not completed: it was declined, ran out of time, or its answer did not fit.
    SignInFailed,
    /// The account's subscription does not include use from this app.
    SubscriptionNotEligible,
    /// ChatGPT refused the code of a sign-in the user approved. ChatGPT answers a free account
    /// this way: only Plus and Pro plans may be used from other apps.
    ChatGptSignInRefused,
    /// The subscription's usage limit is reached.
    UsageLimitReached,
    /// The account has no credits left: they have to be bought, or the plan upgraded.
    CreditsExhausted,
    /// A scoresheet photo could not be read, decoded or encoded within the supported bounds.
    PhotoUnreadable,
    /// A scoresheet photo could not be saved to or read from this computer.
    PhotoStorage,
    /// The system clipboard does not currently contain a readable image.
    ClipboardEmpty,
    /// The chosen model does not accept image inputs.
    ImagesUnsupported,
    /// The photos could not be read as a chess scoresheet with any legal move.
    ScoresheetUnreadable,
    /// The model's reading of a board picture was refused in every round.
    PositionUnreadable,
    /// The book's moves after a diagram: none given, or no reply with a playable first move in
    /// any round.
    BookMovesUnreadable,
    /// A notes import or a material's file was given a file of a kind it does not read, or a Word
    /// document without its main part.
    DocumentUnsupported,
    /// A picked document (notes import or material file), its archive or its unpacked text is
    /// beyond the reader's bounds.
    DocumentTooLarge,
    /// A picked document (notes import or material file) could not be opened or read: not a regular file, a damaged archive
    /// or XML, nesting beyond the bound, an entity reference, or text that is not UTF-8.
    DocumentUnreadable,
    /// The model's proposals for a part of a notes import were refused in every round.
    ProposalsUnreadable,
    /// A file attached to a material yields no part with text (an empty text or Word file, a PGN
    /// file without a game).
    MaterialEmpty,
    /// A PDF attached to a material has no text layer: only pictures of pages.
    MaterialNoText,
    /// The store for attached files would pass its total bound.
    MaterialStoreFull,
    /// A player's save of a material's text was refused because the file changed after the editor
    /// loaded it (the Coach or another window wrote it meanwhile); nothing was written.
    Conflict,
    /// The practice session a feedback turn names is not stored, has no attempts or cannot be
    /// read, so the turn did not start (f-20261212-03).
    PracticeSessionUnreadable,
}

impl From<AttemptError<CoachError>> for CoachError {
    fn from(error: AttemptError<CoachError>) -> Self {
        match error {
            AttemptError::InvalidId => Self::InvalidInput,
            AttemptError::Cancelled => Self::Cancelled,
            AttemptError::Failed(error) => error,
        }
    }
}
