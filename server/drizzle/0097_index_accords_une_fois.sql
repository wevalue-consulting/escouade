-- Un index, additif : aucune ligne n'est touchée (#524, point 4).
--
-- `approval_requests_allow_once_idx` : l'avertissement « ce contenu a peut-être déjà été envoyé »
-- cherche, pour une demande de partage privé, les « Autoriser une fois » de la même personne et du
-- même contenu (`servedLike`, `src/approvals/store.ts`). Avant, il ne lisait que les 100 dernières
-- demandes de la personne (`list`), et un envoi parti sortait de cette liste dès que ses collègues IA
-- en ouvraient 100 autres. Partiel : seules les demandes autorisées une fois y entrent.
CREATE INDEX "approval_requests_allow_once_idx" ON "approval_requests" USING btree ("owner_user_id","action_digest") WHERE "approval_requests"."decision" = 'allow_once';
