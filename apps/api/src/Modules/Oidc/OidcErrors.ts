export type OAuthErrorCode =
    | "invalid_request"
    | "invalid_client"
    | "invalid_grant"
    | "unauthorized_client"
    | "unsupported_grant_type"
    | "invalid_scope"
    | "invalid_target"
    | "access_denied"
    | "login_required"
    | "interaction_required"
    | "server_error"
    | "temporarily_unavailable"
    | "invalid_token";

/** RFC 6749 error. Rendered as `{ error, error_description }` by the OAuth routes, never as a problem document. */
export class OAuthError extends Error {
    public constructor(
        public readonly statusCode: number,
        public readonly error: OAuthErrorCode,
        description: string,
        public readonly headers: Readonly<Record<string, string>> = {}
    ) {
        super(description);
        this.name = "OAuthError";
    }

    public static badRequest(error: OAuthErrorCode, description: string): OAuthError {
        return new OAuthError(400, error, description);
    }
}
