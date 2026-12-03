# Guide d'Escouade

Escouade donne à chaque agent public un collègue IA : il lit, cherche, rédige et remplit à sa place,
demande avant les actions sensibles et trace tout. Il est installé dans l'infrastructure de
l'administration, utilise les modèles d'Albert et la connexion ProConnect.

## Vue d'ensemble

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'Source Sans 3, Arial, sans-serif','fontSize':'15px','primaryColor':'#f5f5fe','primaryTextColor':'#141428','primaryBorderColor':'#000091','lineColor':'#000091','clusterBkg':'#ffffff','clusterBorder':'#000091','edgeLabelBackground':'#ffffff'}}}%%
flowchart LR
  subgraph ministere["Infrastructure du ministère"]
    agent(["Agent public<br/>navigateur"])
    app["Application Escouade"]
    srv["Serveur Escouade<br/>règles et registre"]
    db[("PostgreSQL<br/>conversations, registre")]
    subgraph postes["Postes isolés"]
      c1["Collègue IA 1<br/>navigateur, fichiers"]
      c2["Collègue IA 2"]
    end
    outils["Outils du ministère<br/>Docs, Grist, Fichiers, messagerie"]
  end
  albert["Albert<br/>DINUM"]
  pc["ProConnect<br/>DINUM"]
  agent --> app --> srv
  srv --> db
  srv -->|"chaque action passe une règle"| c1
  srv --> c2
  c1 --> outils
  srv -->|"modèles"| albert
  agent -.->|"connexion"| pc
  pc -.-> srv
  classDef bleu fill:#000091,stroke:#000091,color:#ffffff
  classDef etat fill:#ffffff,stroke:#000091,stroke-dasharray:5 4,color:#000091
  classDef ia fill:#f5f5fe,stroke:#000091,color:#141428
  classDef rouge fill:#fff4f3,stroke:#e1000f,color:#141428
  classDef vert fill:#e9f8ee,stroke:#18753c,color:#141428
  class app,srv bleu
  class albert,pc etat
  class c1,c2 ia
```

Tout tourne dans l'infrastructure du ministère, sauf les deux services de l'État : Albert pour les
modèles et ProConnect pour la connexion.

## Trois guides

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
