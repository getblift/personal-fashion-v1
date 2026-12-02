using 'main.bicep'

param env = 'beta'
// Account-specific names come from infra/local.env (not in git; copy infra/local.env.example).
param ownerEmail = readEnvironmentVariable('OWNER_EMAIL')
param acrName = readEnvironmentVariable('ACR_NAME')
param foundryName = readEnvironmentVariable('FOUNDRY_NAME')
param foundryResourceGroup = readEnvironmentVariable('FOUNDRY_RESOURCE_GROUP')
param googleClientIds = readEnvironmentVariable('GOOGLE_CLIENT_IDS', '')
param monthlyBudget = 250
// First day of the month of the first deployment. Set once; never change it afterwards.
param budgetStartDate = '2026-11-01'
param createPostgres = true
param extensionOrigin = 'chrome-extension://REPLACE_WITH_EXTENSION_ID'
param apiMinReplicas = 1
// Passed on the command line: pgAdminPassword
