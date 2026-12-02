// Stylist MVP infrastructure: one resource group, East US 2, cost-first.
// Deploy:  az deployment group what-if -g <rg> -f main.bicep -p <env>.bicepparam
targetScope = 'resourceGroup'

@description('Short environment name: dev or beta or prod.')
@allowed(['dev', 'beta', 'prod'])
param env string

param location string = resourceGroup().location
param prefix string = 'stylist'

@description('Email that receives budget alerts.')
param ownerEmail string

@description('Monthly budget in USD for this resource group.')
param monthlyBudget int = 30

@description('Budget start: first day of the current month, yyyy-MM-01.')
param budgetStartDate string

@description('Create PostgreSQL in Azure (Burstable B1ms, the smallest size: about $16/month with 32 GB).')
param createPostgres bool = false

@description('Region for Postgres. This subscription may not create Postgres in eastus2 (Dec 2026: eastus2, eastus, westus2 restricted).')
param pgLocation string = location

@description('Postgres server name (globally unique). Empty: stylist-<env>-pg.')
param pgServerName string = ''

param pgAdminLogin string = 'stylistadmin'

@secure()
@description('PostgreSQL admin password. Only used when createPostgres is true.')
param pgAdminPassword string = ''

@description('Existing container registry (reused, not created).')
param acrName string
param acrResourceGroup string = 'MolecularGlue-RG'

@description('Existing Foundry resource that hosts FLUX.2 (reused, not created).')
param foundryName string
param foundryResourceGroup string

@description('Chrome extension origin allowed to upload photos, e.g. chrome-extension://abcdef...')
param extensionOrigin string

@description('Images. The first deploy uses a public hello-world image until CI pushes ours.')
param apiImage string = 'mcr.microsoft.com/k8se/quickstart:latest'
param workerImage string = 'mcr.microsoft.com/k8se/quickstart:latest'

@description('Identity-check sidecar image (apps/vision). Empty: no sidecar, try-ons run without the check.')
param visionImage string = ''

@description('Refuse try-ons that fail the identity checks (only with the sidecar).')
param identityStrict bool = true

@secure()
@description('API key for the reasoning model provider (OpenRouter). Passed from the shell, never stored in files.')
param llmApiKey string = ''

@secure()
@description('Access code for the /try page. Empty disables the page (fail closed).')
param tryAccessCode string = ''

@secure()
@description('PostHog project API key for analytics and AI traces. Empty turns analytics off.')
param posthogApiKey string = ''

@description('PostHog host: https://us.i.posthog.com or https://eu.i.posthog.com.')
param posthogHost string = 'https://us.i.posthog.com'

@description('Track users who have not chosen yet. Only dev should be on; elsewhere tracking waits for consent.')
@allowed(['on', 'off'])
param analyticsDefault string = 'off'

@description('Google accounts allowed to use the extension (comma-separated; "*" = any). Empty = nobody.')
param allowedEmails string = ''

@description('Most garments per try-on (1-7). Each garment is one render pass (about $0.06-0.08).')
@minValue(1)
@maxValue(7)
param tryMaxGarments int = 3

@description('Check each try-on pass with the free vision model and re-render once if the person or item is wrong.')
param tryCheck bool = true

@description('Most re-renders per try-on when a check fails (each costs one image).')
@minValue(0)
@maxValue(5)
param tryMaxRetries int = 1

@description('oneshot: all items in one image call, regenerate only if the check fails. per-item: one image call per item.')
@allowed(['oneshot', 'per-item'])
param tryMode string = 'oneshot'

@description('Most try-ons per day per API copy.')
param tryDailyLimit int = 30

@description('Vision model provider: azure (deployment on the Foundry resource, managed identity, no key) or openrouter (needs llmApiKey).')
@allowed(['azure', 'openrouter'])
param llmProvider string = 'azure'
param llmBaseUrl string = 'https://openrouter.ai/api/v1'

@description('Azure OpenAI deployment for the decision and check steps, and the model behind it. Target: gpt-6.1-terra once the subscription has quota for it; gpt-5-mini meanwhile.')
param visionDeployment string = 'vision-check'
param visionModel string = 'gpt-5-mini'
param visionModelVersion string = '2025-08-07'
@description('Thousands of tokens per minute for the vision deployment.')
param visionCapacity int = 100

@description('Google OAuth client IDs (comma-separated) whose ID tokens the mobile app may sign in with.')
param googleClientIds string = ''

// Shopping links (mobile app). 'unset' leaves that store's links untracked.
@description('Amazon Associates tracking ID, e.g. blift-21.')
param amazonAssociateTag string = 'unset'
@description('Flipkart affiliate ID (affid).')
param flipkartAffid string = 'unset'
@description('Network deep-link template for Ajio, with {url} and {subid}.')
param ajioDeeplinkTemplate string = 'unset'
@secure()
@description('Shared secret affiliate networks send with each sale postback (?token=).')
param affiliatePostbackToken string = ''

@secure()
@description('Postgres connection string for an outside database. Ignored when createPostgres is true.')
param databaseUrl string = ''

@description('Entra External ID tenant ID (customer tenant). Empty until Phase C.')
param entraTenantId string = ''

@description('Client ID of the stylist-api app registration. Empty until Phase C.')
param entraAudience string = ''

@description('Deploy the worker and scheduled jobs. False in dev so Neon free can sleep; workers run locally.')
param enableBackgroundCompute bool = true

param apiMinReplicas int = 0
param apiMaxReplicas int = 3
param workerMaxReplicas int = 4

var name = '${prefix}-${env}'
var tags = {
  project: prefix
  env: env
  owner: ownerEmail
}
var roleStorageBlobDataContributor = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'

// 1. Network: none. A Container Apps environment in our own VNet makes Azure create a Standard
// load balancer and public IP, billed to us (~INR 1,660 of Nov 2026's ~INR 2,080 in dev). Postgres
// uses a public endpoint instead: TLS required, Azure-hosted clients only, password auth.

// 2. Logs: daily cap keeps ingestion inside the free 5 GB a month.
resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${name}-logs'
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
    workspaceCapping: { dailyQuotaGb: json('0.15') }
  }
}

// 3. Storage for photos, product images, results and exports.
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: toLower(replace('${prefix}${env}${uniqueString(resourceGroup().id)}', '-', ''))
  location: location
  tags: tags
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    accessTier: 'Hot'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    cors: {
      corsRules: [
        {
          allowedOrigins: [extensionOrigin]
          allowedMethods: ['PUT', 'GET', 'HEAD']
          allowedHeaders: ['x-ms-blob-type', 'x-ms-blob-content-type', 'content-type', 'x-ms-version']
          exposedHeaders: ['etag']
          maxAgeInSeconds: 3600
        }
      ]
    }
    deleteRetentionPolicy: { enabled: true, days: 7 }
  }
}

resource containers 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = [for c in ['photos', 'products', 'results', 'exports', 'traces', 'consent']: {
  parent: blobService
  name: c
  properties: { publicAccess: 'None' }
}]

resource lifecycle 'Microsoft.Storage/storageAccounts/managementPolicies@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    policy: {
      rules: [
        {
          name: 'expire-unsaved-results'
          enabled: true
          type: 'Lifecycle'
          definition: {
            filters: { blobTypes: ['blockBlob'], prefixMatch: ['results/'] }
            actions: { baseBlob: { delete: { daysAfterModificationGreaterThan: 30 } } }
          }
        }
        {
          // Try-on traces: the shopper's photo, product photos, renders and the full record.
          name: 'expire-traces'
          enabled: true
          type: 'Lifecycle'
          definition: {
            filters: { blobTypes: ['blockBlob'], prefixMatch: ['traces/'] }
            actions: { baseBlob: { delete: { daysAfterModificationGreaterThan: 30 } } }
          }
        }
        {
          name: 'expire-exports'
          enabled: true
          type: 'Lifecycle'
          definition: {
            filters: { blobTypes: ['blockBlob'], prefixMatch: ['exports/'] }
            actions: { baseBlob: { delete: { daysAfterModificationGreaterThan: 7 } } }
          }
        }
      ]
    }
  }
}

// 4. One identity for every app and job.
resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${name}-id'
  location: location
  tags: tags
}

resource blobRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, identity.id, roleStorageBlobDataContributor)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleStorageBlobDataContributor)
  }
}

module acrPull 'modules/acr-pull.bicep' = {
  name: '${name}-acrpull'
  scope: resourceGroup(acrResourceGroup)
  params: { acrName: acrName, principalId: identity.properties.principalId }
}

module foundryUser 'modules/foundry-user.bicep' = {
  name: '${name}-foundry'
  scope: resourceGroup(foundryResourceGroup)
  params: {
    foundryName: foundryName
    principalId: identity.properties.principalId
    visionDeployment: llmProvider == 'azure' ? visionDeployment : ''
    visionModel: visionModel
    visionModelVersion: visionModelVersion
    visionCapacity: visionCapacity
  }
}

// 5. PostgreSQL (beta and prod only). Private access through the delegated subnet.
resource pg 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = if (createPostgres) {
  name: empty(pgServerName) ? '${name}-pg' : pgServerName
  location: pgLocation
  tags: tags
  sku: { name: 'Standard_B1ms', tier: 'Burstable' }
  properties: {
    version: '17'
    administratorLogin: pgAdminLogin
    administratorLoginPassword: pgAdminPassword
    storage: { storageSizeGB: 32, autoGrow: 'Disabled' }
    backup: { backupRetentionDays: 7, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: 'Disabled' }
    network: { publicNetworkAccess: 'Enabled' }
    authConfig: { passwordAuth: 'Enabled', activeDirectoryAuth: 'Disabled' }
  }
}

// "Allow Azure services": the API's outgoing addresses are Azure's shared pool, so a narrower
// rule isn't possible without a VNet (and its load balancer). TLS is required by default.
resource pgAllowAzure 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = if (createPostgres) {
  parent: pg
  name: 'AllowAzureServices'
  properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' }
}

var dbUrl = createPostgres
  ? 'postgresql://${pgAdminLogin}:${uriComponent(pgAdminPassword)}@${pg!.properties.fullyQualifiedDomainName}:5432/stylist?sslmode=require'
  : databaseUrl

resource pgDb 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = if (createPostgres) {
  parent: pg
  name: 'stylist'
  properties: { charset: 'UTF8', collation: 'en_US.utf8' }
}

// 6. Web PubSub Free tier: 20 connections, 20,000 messages a day.
resource pubsub 'Microsoft.SignalRService/webPubSub@2024-03-01' = {
  name: '${name}-pubsub'
  location: location
  tags: tags
  sku: { name: 'Free_F1', tier: 'Free', capacity: 1 }
  properties: {}
}

// 7. Container Apps environment: Consumption profile only (no dedicated profile,
// no private endpoint, no maintenance window, so no management fee).
resource acaEnv 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: '${name}-env'
  location: location
  tags: tags
  properties: {
    workloadProfiles: [ { name: 'Consumption', workloadProfileType: 'Consumption' } ]
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
  }
}

var acrServer = '${acrName}.azurecr.io'
var usesAcr = startsWith(apiImage, acrServer)
var commonSecrets = [
  { name: 'llm-api-key', value: empty(llmApiKey) ? 'unset' : llmApiKey }
  { name: 'database-url', value: empty(dbUrl) ? 'unset' : dbUrl }
  { name: 'pubsub-connection', value: pubsub.listKeys().primaryConnectionString }
  { name: 'posthog-api-key', value: empty(posthogApiKey) ? 'unset' : posthogApiKey }
  { name: 'affiliate-postback-token', value: empty(affiliatePostbackToken) ? 'unset' : affiliatePostbackToken }
]
var commonEnv = [
  { name: 'APP_ENV', value: env }
  { name: 'AZURE_CLIENT_ID', value: identity.properties.clientId }
  { name: 'STORAGE_ACCOUNT', value: storage.name }
  { name: 'FOUNDRY_ENDPOINT', value: 'https://${foundryName}.cognitiveservices.azure.com/' }
  { name: 'LLM_PROVIDER', value: llmProvider }
  { name: 'LLM_BASE_URL', value: llmBaseUrl }
  { name: 'AZURE_OPENAI_ENDPOINT', value: 'https://${foundryName}.openai.azure.com/' }
  { name: 'AZURE_OPENAI_DEPLOYMENT', value: visionDeployment }
  { name: 'LLM_API_KEY', secretRef: 'llm-api-key' }
  { name: 'DATABASE_URL', secretRef: 'database-url' }
  { name: 'PUBSUB_CONNECTION', secretRef: 'pubsub-connection' }
  { name: 'POSTHOG_API_KEY', secretRef: 'posthog-api-key' }
  { name: 'POSTHOG_HOST', value: posthogHost }
  { name: 'ANALYTICS_DEFAULT', value: analyticsDefault }
  { name: 'ENTRA_TENANT_ID', value: entraTenantId }
  { name: 'ENTRA_ISSUER', value: empty(entraTenantId) ? '' : 'https://${entraTenantId}.ciamlogin.com/${entraTenantId}/v2.0' }
  { name: 'ENTRA_AUDIENCE', value: entraAudience }
  { name: 'GOOGLE_CLIENT_IDS', value: googleClientIds }
  { name: 'PUBLIC_URL', value: 'https://${name}-api.${acaEnv.properties.defaultDomain}' }
  { name: 'AMAZON_ASSOCIATE_TAG', value: amazonAssociateTag }
  { name: 'FLIPKART_AFFID', value: flipkartAffid }
  { name: 'AJIO_DEEPLINK_TEMPLATE', value: ajioDeeplinkTemplate }
  { name: 'AFFILIATE_POSTBACK_TOKEN', secretRef: 'affiliate-postback-token' }
]
var registries = usesAcr ? [ { server: acrServer, identity: identity.id } ] : []
// Microsoft's placeholder image listens on port 80 and has no health routes.
var isPlaceholder = startsWith(apiImage, 'mcr.microsoft.com/k8se/quickstart')
var apiPort = isPlaceholder ? 80 : 8080
var apiProbes = isPlaceholder ? [] : [
  { type: 'Liveness', httpGet: { path: '/healthz', port: 8080 }, periodSeconds: 30 }
  { type: 'Readiness', httpGet: { path: '/readyz', port: 8080 }, periodSeconds: 10 }
]

resource api 'Microsoft.App/containerApps@2024-03-01' = {
  name: '${name}-api'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${identity.id}': {} } }
  properties: {
    environmentId: acaEnv.id
    workloadProfileName: 'Consumption'
    configuration: {
      // Single: a new version gets traffic only after it passes its readiness check; the old one
      // keeps serving until then (zero-downtime). Rollback = redeploy the previous image tag.
      activeRevisionsMode: 'Single'
      ingress: { external: true, targetPort: apiPort, transport: 'auto', allowInsecure: false }
      secrets: concat(commonSecrets, [ { name: 'try-access-code', value: empty(tryAccessCode) ? 'unset' : tryAccessCode } ])
      registries: registries
    }
    template: {
      containers: concat([
        {
          name: 'api'
          image: apiImage
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: concat(commonEnv, [
            { name: 'PG_POOL_MAX', value: '5' }
            { name: 'TRY_ACCESS_CODE', secretRef: 'try-access-code' }
            { name: 'TRY_DAILY_LIMIT', value: string(tryDailyLimit) }
            { name: 'ALLOWED_EMAILS', value: allowedEmails }
            { name: 'TRY_MAX_GARMENTS', value: string(tryMaxGarments) }
            { name: 'TRY_CHECK', value: tryCheck ? 'on' : 'off' }
            { name: 'TRY_MAX_RETRIES', value: string(tryMaxRetries) }
            { name: 'TRY_MODE', value: tryMode }
          ], empty(visionImage) ? [] : [
            { name: 'VISION_URL', value: 'http://127.0.0.1:8090' }
            { name: 'IDENTITY_STRICT', value: identityStrict ? 'on' : 'off' }
          ])
          probes: apiProbes
        }
      ], empty(visionImage) ? [] : [
        {
          // Measures each render against the user's photo; localhost only, no ingress.
          // 0.25+0.5 CPU and 0.5+1 GiB make a valid 0.75 CPU / 1.5 GiB consumption size.
          name: 'vision'
          image: visionImage
          resources: { cpu: json('0.5'), memory: '1Gi' }
          probes: [
            { type: 'Liveness', httpGet: { path: '/health', port: 8090 }, periodSeconds: 30 }
            { type: 'Readiness', httpGet: { path: '/health', port: 8090 }, periodSeconds: 10 }
          ]
        }
      ])
      scale: {
        minReplicas: apiMinReplicas
        maxReplicas: apiMaxReplicas
        rules: [ { name: 'http', http: { metadata: { concurrentRequests: '50' } } } ]
      }
    }
  }
  dependsOn: [acrPull]
}

resource worker 'Microsoft.App/containerApps@2024-03-01' = if (enableBackgroundCompute) {
  name: '${name}-worker'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${identity.id}': {} } }
  properties: {
    environmentId: acaEnv.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      secrets: commonSecrets
      registries: registries
    }
    template: {
      containers: [
        {
          name: 'worker'
          image: workerImage
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: concat(commonEnv, [ { name: 'PG_POOL_MAX', value: '3' } ])
        }
      ]
      scale: {
        minReplicas: 0
        maxReplicas: workerMaxReplicas
        // KEDA PostgreSQL scaler: one replica per 5 waiting pg-boss jobs.
        rules: [
          {
            name: 'pending-jobs'
            custom: {
              type: 'postgresql'
              metadata: {
                // Must match apps/worker/test/jobs.test.ts. Only our queues; internal pg-boss queues excluded.
                query: 'SELECT COUNT(*) FROM pgboss.job WHERE state IN (\'created\', \'retry\') AND name IN (\'job-steps\', \'render\', \'catalog\', \'privacy\')'
                targetQueryValue: '5'
              }
              auth: [ { secretRef: 'database-url', triggerParameter: 'connection' } ]
            }
          }
        ]
      }
    }
  }
  dependsOn: [acrPull]
}

// 8. Jobs. Same worker image, different command.
var jobs = [
  { name: 'migrate', trigger: 'Manual', cron: '', cmd: 'migrate' }
  { name: 'sweeper', trigger: 'Schedule', cron: '*/1 * * * *', cmd: 'sweep' }
  { name: 'grants', trigger: 'Schedule', cron: '5 0 1 * *', cmd: 'grant-monthly-credits' }
  { name: 'cleanup', trigger: 'Schedule', cron: '15 3 * * *', cmd: 'cleanup' }
  { name: 'health', trigger: 'Schedule', cron: '*/5 * * * *', cmd: 'healthcheck' }
]

resource jobRes 'Microsoft.App/jobs@2024-03-01' = [for j in jobs: if (enableBackgroundCompute || j.trigger == 'Manual') {
  name: '${name}-${j.name}'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${identity.id}': {} } }
  properties: {
    environmentId: acaEnv.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: j.trigger
      replicaTimeout: 300
      replicaRetryLimit: 1
      manualTriggerConfig: j.trigger == 'Manual' ? { parallelism: 1, replicaCompletionCount: 1 } : null
      scheduleTriggerConfig: j.trigger == 'Schedule' ? { cronExpression: j.cron, parallelism: 1, replicaCompletionCount: 1 } : null
      secrets: commonSecrets
      registries: registries
    }
    template: {
      containers: [
        {
          name: j.name
          image: workerImage
          args: ['job', j.cmd]
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: concat(commonEnv, [ { name: 'PG_POOL_MAX', value: '1' } ])
        }
      ]
    }
  }
  dependsOn: [acrPull]
}]

// 9. Budget with email alerts at 50%, 80% and 100% of actual spend.
resource budget 'Microsoft.Consumption/budgets@2023-11-01' = {
  name: '${name}-budget'
  properties: {
    category: 'Cost'
    amount: monthlyBudget
    timeGrain: 'Monthly'
    timePeriod: { startDate: budgetStartDate }
    notifications: {
      at50: { enabled: true, operator: 'GreaterThanOrEqualTo', threshold: 50, contactEmails: [ownerEmail], thresholdType: 'Actual' }
      at80: { enabled: true, operator: 'GreaterThanOrEqualTo', threshold: 80, contactEmails: [ownerEmail], thresholdType: 'Actual' }
      at100: { enabled: true, operator: 'GreaterThanOrEqualTo', threshold: 100, contactEmails: [ownerEmail], thresholdType: 'Actual' }
    }
  }
}

output apiUrl string = 'https://${api.properties.configuration.ingress.fqdn}'
output storageAccount string = storage.name
output identityClientId string = identity.properties.clientId
output pubsubName string = pubsub.name
output postgresHost string = pg.?properties.fullyQualifiedDomainName ?? 'not created (dev uses Docker + Neon free)'
