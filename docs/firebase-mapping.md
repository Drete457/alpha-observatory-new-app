# Firebase to MariaDB Migration Mapping

Este documento define o mapeamento campo-a-campo entre o Firebase Firestore e o novo schema MariaDB.
É a referência autoritativa para o script de migração em scripts/migrate-legacy.ts.

## Princípios Gerais

1. Gerar novos CHAR(36) UUIDs para todos os records (usar crypto.randomUUID() ou equivalente)
2. Guardar o Firebase ID original num campo legacy_firebase_id quando aplicável
3. Tratar strings: trim(), normalizar emails para lowercase, capitalize em nomes próprios
4. Converter timestamps Firebase (milissegundos ou Date objects) para DATETIME(3)
5. Arrays do Firebase viram tabelas separadas (user_media, user_social)
6. Referências que apontam para records inexistentes ficam NULL e são marcadas como órfãs
7. Campos em falta no Firebase ficam NULL no MariaDB (respeitar NOT NULL do schema)
8. Valores de enum não reconhecidos ficam NULL com log de warning
9. A migração deve ser idempotente (pode ser corrida várias vezes sem duplicar)
10. Todas as mutações durante a migração devem criar audit_logs com action='import'

## Estrutura dos Dados de Entrada

Os dados são exportados do Firebase como JSON manual:

data/
firebase-export/
users.json → array de objects { id, ...fields }
activities.json → array de objects
activityParticipants.json
receptionEntries.json
pendingRegistrations.json (se existir)
settingsCountries.json
settingsGeneric.json

Cada ficheiro JSON tem a estrutura:
[
{
"id": "firebase_doc_id",
"fieldName": value,
...
}
]

## Mapeamento: users

Firebase field → MariaDB column Transformação
─────────────────────────────────────────────────────────────────────────
id (doc ID) → (novo UUID gerado) Guardar em legacy_firebase_id
name → full_name trim(), capitalize cada palavra
email → email trim(), lowercase, validar formato
emailVerified → email_verified Converter timestamp → DATETIME(3)
photoURL → image Validar URL, null se vazio
followedBy → followed_by_id Lookup por legacy_firebase_id → novo UUID
country → country_id Lookup por code ou name → settings_countries.id
localHour → local_hour trim(), null se vazio
mediaContacted → user_media (tabela) Array → rows em user_media
firstActivityDate → first_activity_date Converter timestamp → DATETIME(3)
contactedBy → contacted_by_id Lookup por legacy_firebase_id → novo UUID
gender → gender Normalizar: 'm'→'male', 'f'→'female', etc.
groupAge → group_age Normalizar: '18a25'→'18-25', etc.
occupation → occupation trim(), null se vazio
contactType → contact_type Normalizar: 'vol'→'volunteer', etc.
role → role_id Lookup por name → roles.id
status → status Normalizar: 'ativo'→'active', etc.
createdAt → created_at Converter timestamp → DATETIME(3)
updatedAt → updated_at Converter timestamp → DATETIME(3)
createdBy → created_by_id Lookup por legacy_firebase_id → novo UUID
deletedAt → deleted_at Converter timestamp → DATETIME(3)
deletedBy → deleted_by_id Lookup por legacy_firebase_id → novo UUID
social → user_social (tabela) Array de strings → rows com platform
socialInfo → user_social (tabela) Array de objects {platform, handle}

### Normalização de gender

Firebase value → MariaDB value
─────────────────────────────────────────
'male', 'm', 'Male', 'M' → 'male'
'female', 'f', 'Female', 'F' → 'female'
'other', 'o', 'Other', 'O' → 'other'
'prefer_not_to_say', 'p', 'PNS' → 'prefer_not_to_say'
null, undefined, '' → NULL
outro → NULL + warning log

### Normalização de group_age

Firebase value → MariaDB value
─────────────────────────────────────────
'18-25', '18a25', '18_25' → '18-25'
'26-35', '26a35', '26_35' → '26-35'
'36-50', '36a50', '36_50' → '36-50'
'50+', '50mais', '50+' → '50+'
null, undefined, '' → NULL
outro → NULL + warning log

### Normalização de contact_type

Firebase value → MariaDB value
─────────────────────────────────────────
'volunteer', 'vol', 'Voluntário' → 'volunteer'
'beneficiary', 'ben', 'Beneficiário' → 'beneficiary'
'partner', 'par', 'Parceiro' → 'partner'
'other', 'outro', 'Outro' → 'other'
null, undefined, '' → NULL
outro → NULL + warning log

### Normalização de status

Firebase value → MariaDB value
─────────────────────────────────────────
'active', 'ativo', 'Active' → 'active'
'inactive', 'inativo', 'Inactive' → 'inactive'
'suspended', 'suspenso' → 'suspended'
null, undefined, '' → 'active' (default)
outro → 'inactive' + warning log

## Mapeamento: user_media (tabela nova)

Origem: users[].mediaContacted (array de strings)

Para cada elemento do array:

- Gerar novo UUID para id
- user_id → UUID do user correspondente
- media_type → valor do array (trim(), lowercase)
- created_at → NOW()

Exemplo:
Firebase: mediaContacted: ['WhatsApp', 'Email', 'Telefone']
MariaDB user_media:

- { id: uuid1, user_id: uuid_user, media_type: 'whatsapp' }
- { id: uuid2, user_id: uuid_user, media_type: 'email' }
- { id: uuid3, user_id: uuid_user, media_type: 'telefone' }

## Mapeamento: user_social (tabela nova)

Origem: users[].social (array de strings) OU users[].socialInfo (array de objects)

Caso 1 - social é array de strings:

- platform → valor do array (trim(), lowercase)
- handle → NULL

Caso 2 - socialInfo é array de objects { platform, handle }:

- platform → object.platform (trim(), lowercase)
- handle → object.handle (trim(), null se vazio)

Para cada elemento:

- Gerar novo UUID para id
- user_id → UUID do user correspondente
- created_at → NOW()

## Mapeamento: activities

Firebase field → MariaDB column Transformação
─────────────────────────────────────────────────────────────────────────
id (doc ID) → (novo UUID gerado) Guardar em legacy_firebase_id
activityType → activity_type_id Lookup por name → activity_types.id
activityDate → activity_date Converter timestamp → DATETIME(3)
title → title trim(), null se vazio
notes → notes trim(), null se vazio
createdAt → created_at Converter timestamp → DATETIME(3)
updatedAt → updated_at Converter timestamp → DATETIME(3)
createdBy → created_by_id Lookup por legacy_firebase_id → novo UUID
deletedAt → deleted_at Converter timestamp → DATETIME(3)
deletedBy → deleted_by_id Lookup por legacy_firebase_id → novo UUID

### Activity types iniciais (seed)

Os seguintes activity_types devem existir antes da migração:

- 'Contact session'
- 'Community Meeting (Alpha Cafe)'
- 'Actives Ambit (Base Ambit) Meeting'
- 'Seasonal Event'

Se o Firebase tiver um nome não reconhecido, criar novo activity_type com is_active=true.

## Mapeamento: activity_participants

Origem: activities[].participants (array de user IDs) OU coleção separada

Para cada participant:

- Gerar novo UUID para id
- activity_id → UUID da activity correspondente
- user_id → UUID do user correspondente (lookup por legacy_firebase_id)
- attended_at → participant.attendedAt ou activity.activity_date
- notes → participant.notes (null se vazio)
- added_by_id → UUID do user que adicionou (se disponível)
- created_at → NOW()

Constraint: (activity_id, user_id) deve ser único. Se duplicado no Firebase, manter apenas o primeiro e logar warning.

## Mapeamento: reception_entries

Firebase field → MariaDB column Transformação
─────────────────────────────────────────────────────────────────────────
id (doc ID) → (novo UUID gerado) Guardar em legacy_firebase_id
entryDate → entry_date Converter timestamp → DATETIME(3)
user → user_id Lookup por legacy_firebase_id → novo UUID
visitorName → visitor_name trim(), null se vazio
purpose → purpose trim(), null se vazio
notes → notes trim(), null se vazio
createdBy → created_by_id Lookup por legacy_firebase_id → novo UUID
createdAt → created_at Converter timestamp → DATETIME(3)

## Mapeamento: pending_registrations

Se o Firebase tiver uma coleção de pending registrations:

Firebase field → MariaDB column Transformação
─────────────────────────────────────────────────────────────────────────
id (doc ID) → (novo UUID gerado) Guardar em legacy_firebase_id
fullName → full_name trim(), capitalize
email → email trim(), lowercase
followedBy → followed_by_id Lookup
country → country_id Lookup
localHour → local_hour trim()
mediaContacted → (guardar como JSON) Array → JSON string
firstActivityDate → first_activity_date Converter timestamp
contactedBy → contacted_by_id Lookup
gender → gender Normalizar
groupAge → group_age Normalizar
occupation → occupation trim()
contactType → contact_type Normalizar
role → role_id Lookup
status → status 'pending' | 'approved' | 'rejected'
submittedAt → submitted_at Converter timestamp
ipAddress → ip_address Validar formato IP
userAgent → user_agent Guardar como está
reviewedBy → reviewed_by_id Lookup
reviewedAt → reviewed_at Converter timestamp
reviewNotes → review_notes trim()
promotedToUser → promoted_to_user_id Lookup

## Mapeamento: settings_countries

Firebase field → MariaDB column Transformação
─────────────────────────────────────────────────────────────────────────
id (doc ID) → (novo UUID gerado) Guardar em legacy_firebase_id
name → name trim()
code → code uppercase, 2 chars
timezone → timezone trim(), validar IANA timezone
isActive → is_active boolean

Se o Firebase não tiver countries, usar seed padrão com países mais comuns.

## Mapeamento: settings_generic

Firebase field → MariaDB column Transformação
─────────────────────────────────────────────────────────────────────────
key (doc ID) → id trim(), lowercase
value → value JSON.stringify se não for JSON
type → type Inferir: 'string' | 'number' | 'boolean' | 'json'
description → description trim()
updatedAt → updated_at Converter timestamp
updatedBy → updated_by_id Lookup

## Mapeamento: roles e permissions

Estes são seed data, não vêm do Firebase (a menos que exista coleção específica).

Roles iniciais:

- Admin (is_system: true)
- Editor (is_system: true)
- Read (is_system: true)

Permissions iniciais (ver docs/decisions.md secção RBAC).

Se o Firebase tiver roles customizadas, migrar com is_system: false.

## Regras de Lookup

### Lookup de users por legacy_firebase_id

1. Primeiro pass: criar todos os users com legacy_firebase_id
2. Segundo pass: resolver referências (followed_by_id, contacted_by_id, created_by_id, etc.)
3. Se referência não existir → NULL + marcar como órfão

### Lookup de countries

Opção A: Por code (ISO 2 chars) - preferencial
Opção B: Por name (case-insensitive, trim)
Opção C: Se não encontrar → NULL + warning

### Lookup de roles

Por name (case-insensitive, trim)
Se não existir → usar role 'Read' como default + warning

### Lookup de activity_types

Por name (case-insensitive, trim)
Se não existir → criar novo activity_type com is_active=true + log

## Tratamento de Órfãos

Um record é órfão quando:

- Uma foreign key aponta para um ID que não existe no Firebase export
- Exemplo: user.followedBy aponta para user ID que não está no export

Estratégia:

1. Campo fica NULL no MariaDB
2. Adicionar flag is_orphan: boolean (default false) na tabela users
3. Logar em migration_report.json:
   {
   "table": "users",
   "record_id": "novo_uuid",
   "field": "followed_by_id",
   "missing_firebase_id": "abc123",
   "action": "set_to_null"
   }

## Relatório de Migração

O script deve gerar migration_report.json com:

{
"started_at": "ISO timestamp",
"finished_at": "ISO timestamp",
"duration_ms": number,
"summary": {
"users": { "total": 100, "migrated": 98, "orphans": 2, "errors": 0 },
"activities": { "total": 50, "migrated": 50, "orphans": 0, "errors": 0 },
...
},
"orphans": [
{ "table": "users", "record_id": "...", "field": "...", "missing_id": "..." }
],
"warnings": [
{ "table": "users", "record_id": "...", "field": "gender", "value": "unknown", "action": "set_to_null" }
],
"errors": [
{ "table": "users", "record_id": "...", "error": "duplicate email" }
]
}

## Validação Pós-Migração

Após a migração, correr scripts/verify-migration.ts que valida:

1. Contagens: total de records por tabela vs Firebase export
2. Amostragem: 10 records aleatórios comparados campo-a-campo
3. Foreign keys: todas as referências são válidas (sem órfãos não reportados)
4. Unique constraints: sem emails duplicados, sem activity_participants duplicados
5. Enums: todos os valores de enum são válidos
6. Dates: todas as datas estão no formato correto e em timezone consistente
7. Audit logs: existe pelo menos 1 audit_log de action='import' por tabela migrada
8. Orphans: todos os órfãos estão reportados no migration_report.json

## Ordem de Execução

A migração deve correr nesta ordem para respeitar foreign keys:

1. settings_countries (sem dependências)
2. roles (sem dependências)
3. permissions (sem dependências)
4. role_permissions (depende de roles + permissions)
5. users (depende de roles, countries, e de si própria para followed_by/created_by)
   - Pass 1: inserir users sem resolver self-references
   - Pass 2: update para resolver followed_by_id, contacted_by_id, created_by_id, deleted_by_id
6. user_media (depende de users)
7. user_social (depende de users)
8. activity_types (depende de users para created_by_id)
9. activities (depende de activity_types + users)
10. activity_participants (depende de activities + users)
11. reception_entries (depende de users)
12. pending_registrations (depende de users + roles + countries)
13. settings_generic (depende de users para updated_by_id)
14. accounts, sessions, verification_tokens (Auth.js - opcional, depende de users)
15. audit_logs (depende de users)

## Script de Migração - Estrutura

scripts/migrate-legacy.ts deve ter:

1. loadFirebaseExport() - lê JSON files
2. generateIdMap() - cria mapa firebase_id → novo_uuid para cada tabela
3. migrateSettingsCountries()
4. migrateRoles()
5. migratePermissions()
6. migrateRolePermissions()
7. migrateUsers() - 2 passes
8. migrateUserMedia()
9. migrateUserSocial()
10. migrateActivityTypes()
11. migrateActivities()
12. migrateActivityParticipants()
13. migrateReceptionEntries()
14. migratePendingRegistrations()
15. migrateSettingsGeneric()
16. generateMigrationReport()
17. validateMigration()

Cada função deve:

- Ser transacional (rollback em erro)
- Logar progresso
- Retornar contagens (migrated, orphans, errors)
- Ser idempotente (verificar se já foi migrado antes de inserir)

## Exemplo de Transformação de Timestamp

Firebase timestamps podem vir em vários formatos:

1. Milliseconds since epoch: 1609459200000
   → new Date(1609459200000).toISOString().slice(0, 23) + 'Z'

2. Firebase Timestamp object: { seconds: 1609459200, nanoseconds: 0 }
   → new Date(seconds * 1000 + nanoseconds / 1000000).toISOString().slice(0, 23) + 'Z'

3. ISO string: "2021-01-01T00:00:00.000Z"
   → já está no formato correto

4. null/undefined
   → NULL

Função helper:
function convertTimestamp(value: any): string | null {
if (!value) return null;
if (typeof value === 'number') {
return new Date(value).toISOString().slice(0, 23) + 'Z';
}
if (typeof value === 'object' && value.seconds !== undefined) {
const ms = value.seconds * 1000 + (value.nanoseconds || 0) / 1000000;
return new Date(ms).toISOString().slice(0, 23) + 'Z';
}
if (typeof value === 'string') {
const d = new Date(value);
if (!isNaN(d.getTime())) {
return d.toISOString().slice(0, 23) + 'Z';
}
}
return null;
}

## Exemplo de Capitalize para Nomes

function capitalizeName(name: string): string {
if (!name) return '';
return name
.trim()
.split(' ')
.map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
.join(' ');
}

Exceções (manter lowercase):

- 'de', 'da', 'do', 'das', 'dos', 'e', 'van', 'von', 'di'

## Notas Finais

- A migração deve ser corrida primeiro em staging
- Fazer backup da database antes de correr em produção
- O script deve suportar dry-run mode (apenas logar o que faria, sem escrever)
- Em caso de erro a meio, o script deve poder ser re-corrido (idempotente)
- Todos os warnings e errors devem ser logados em migration_report.json
- Após migração bem sucedida, revisar migration_report.json antes de aprovar

## Status de confirmação (Release DoD)

- **Confirmado contra dados reais: PENDENTE do export real.** Phase 11/12 validaram o
  mapeamento com um fixture "desenhado-messy" (`tests/fixtures/firebase-export/`, 8
  ficheiros) e com uma réplica de staging local (`pnpm db:staging:up`): 0 errors, 8/8
  checks de validação PASS, re-run idempotente. Ver `docs/phase-11-migration-spec.md`
  (desvios D1–D13) e `docs/phase-12-qa-release-spec.md`.
- A confirmação final com o export Firebase de produção acontece no cutover (exportar →
  `pnpm db:migrate:legacy:dry` → corrigir este documento se algum campo divergir do
  mapeamento → re-executar). A réplica provou a forma; o export real prova o conteúdo.
