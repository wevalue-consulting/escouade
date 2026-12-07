-- Une colonne, additive et nullable : aucune ligne n'est touchée (#324).
--
-- `sessions.sign_in_provider` : par quel fournisseur la session a été ouverte (`proconnect`, `okta`,
-- `google`, `microsoft`, ou `sso-oidc:<id>` / `sso-saml:<id>`), écrit à la création de la session.
-- La déconnexion ne part chez ProConnect que pour une session ouverte par ProConnect. Une session
-- ouverte avant cette migration garde la colonne vide, et sa déconnexion fait comme avant
-- (`server/src/auth/sign-in-provider.ts`).
ALTER TABLE "sessions" ADD COLUMN "sign_in_provider" text;