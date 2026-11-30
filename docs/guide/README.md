# Guide d'Escouade

Escouade donne à chaque agent public un collègue IA : il lit, cherche, rédige et remplit à sa place,
demande avant les actions sensibles et trace tout. Il est installé dans l'infrastructure de
l'administration, utilise les modèles d'Albert et la connexion ProConnect.

Ce guide a trois parties, une par public :

| Vous êtes | Lisez |
|---|---|
| Agent : vous utilisez Escouade au quotidien | [Guide de l'agent](agents.md) |
| Administrateur, DSI : vous installez et configurez | [Guide de l'administrateur](administrateurs.md) |
| RSSI : vous évaluez et homologuez | [Guide du RSSI](rssi.md) |

## État du produit

Escouade est en cours de construction. Chaque page signale ce qui est **disponible** et ce qui est
**à venir**. Les points à venir suivent la feuille de route de
[`docs/souverainete/plan-retrait-intelligence.md`](../souverainete/plan-retrait-intelligence.md).

Points d'attention à ce stade :

- **L'interface est encore en anglais.** Les libellés cités dans ce guide sont ceux de l'écran, en
  anglais, avec leur sens en français. La traduction est prévue.
- **Le serveur dépend encore de CopilotKit Intelligence** pour conserver les conversations. Ne pas
  déployer en production avant la fin du lot 2, qui supprime cette dépendance.

## Règle de mise à jour

Chaque fonction livrée met à jour la page du guide qui la concerne, dans le même commit. Une fonction
sans page n'est pas terminée.
