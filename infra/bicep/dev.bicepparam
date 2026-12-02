using 'main.bicep'

param env = 'dev'
// Account-specific names come from infra/local.env (not in git; copy infra/local.env.example).
param ownerEmail = readEnvironmentVariable('OWNER_EMAIL')
param acrName = readEnvironmentVariable('ACR_NAME')
param foundryName = readEnvironmentVariable('FOUNDRY_NAME')
param foundryResourceGroup = readEnvironmentVariable('FOUNDRY_RESOURCE_GROUP')
param googleClientIds = readEnvironmentVariable('GOOGLE_CLIENT_IDS', '')
param monthlyBudget = 30
// First day of the month of the first deployment. Set once; never change it afterwards.
param budgetStartDate = '2026-11-01'
// Azure Postgres, Burstable B1ms (smallest): about $16/month. Public endpoint, TLS, Azure-only.
param createPostgres = true
// This subscription can't create Postgres in eastus2/eastus/westus2, and westus3 refused B1ms
// (1 Dec 2026). Central US: $0.0192/h, ~30 ms from the API in eastus2.
param pgLocation = 'centralus'
param pgServerName = 'stylist-dev-pg-cus'
param extensionOrigin = 'chrome-extension://hpclhbchhihihiamgekdojdhpknhggna'
param allowedEmails = readEnvironmentVariable('ALLOWED_EMAILS', '')
// 1 copy always running: waking from zero took 53 s (31 Oct). Cost about $4.75/month.
param apiMinReplicas = 1
// Most items per try-on (1-7). Each item is one render step: about $0.06 and 15 s.
param tryMaxGarments = 5
// Dev only: track test users without asking, so traces appear while testing.
param analyticsDefault = 'on'
param enableBackgroundCompute = false
// Secrets are passed on the command line, never stored in this file:
//   --parameters pgAdminPassword=... (10-deploy.sh reads it from the secrets folder)
