-- Les services du tour sur un fait observé par un collègue IA (#629, spec 17 § 7). Additive : une
-- colonne vide. Aucune ligne existante n'est réécrite : un fait formé avant elle reste sans
-- services (NULL), et une instance à services ne le rend plus au collègue IA.
ALTER TABLE "personal_memories" ADD COLUMN "turn_services" text[];
