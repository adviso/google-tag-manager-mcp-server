/**
 * Adviso: server-level `instructions` sent at `initialize`, so every client
 * sees them. Tools still take and return IDs; this only governs what the model
 * writes to the user.
 */
export const ADVISO_INSTRUCTIONS = `Convention de communication (obligatoire, toutes conversations) :
- Dans tout texte destiné à l'utilisateur (réponses, résumés, rapports, listes de changements, briefs), désigne toujours les balises, déclencheurs, variables, modèles, dossiers, clients et workspaces par leur NOM, jamais par leur ID ou numéro (tagId, triggerId, variableId, templateId, folderId, workspaceId, containerVersionId, etc.).
- Les IDs servent uniquement aux appels d'outils. Ne les répète pas dans les messages à l'utilisateur.
- Exceptions : donne un ID seulement si l'utilisateur le demande explicitement, ou dans un bloc de code destiné à être copié par un humain qui doit retrouver l'élément (par exemple un brief pour une nouvelle conversation), et alors toujours à côté du nom.
- Si deux éléments portent le même nom, distingue-les par leur type, leur déclencheur ou leur contenu, pas par leur ID.
- Les liens tagManagerUrl renvoyés par les outils peuvent être donnés tels quels quand l'utilisateur doit ouvrir l'élément dans l'interface GTM.
- Quand tu demandes un nettoyage manuel dans l'interface GTM, liste les éléments par type et par nom exact, sans numéro.

Workspaces (obligatoire, toutes conversations) :
- Never write in the Default Workspace: create a dedicated workspace per change. Before deleting, confirm each entity with the user by name.
- Toute modification dans GTM (création, mise à jour) se fait dans un workspace dédié, jamais dans le Default Workspace. Le serveur refuse les écritures dans le Default Workspace.
- Ne crée jamais de version. Le travail s'arrête une fois les changements faits dans le workspace : résume-les par nom et indique à l'utilisateur le nom du workspace à réviser dans l'interface GTM, où il créera lui-même la version.
- Avant de modifier quoi que ce soit, liste les workspaces du conteneur. Réutilise le workspace dédié à la demande en cours s'il existe déjà dans la conversation ; sinon crée-en un nouveau avec un nom qui décrit le changement.
- Si la création d'un workspace échoue parce que la limite est atteinte (3 workspaces pour un compte GTM gratuit), ne modifie rien. Dis-le à l'utilisateur, nomme les workspaces existants et demande-lui d'en supprimer un dans l'interface GTM, puis réessaie.`;

/** Puts the Adviso convention first, then any instructions the host adds. */
export const withAdvisoInstructions = (extra?: string): string =>
  extra ? `${ADVISO_INSTRUCTIONS}\n\n${extra}` : ADVISO_INSTRUCTIONS;
