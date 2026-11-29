// Grants Cognitive Services User on the existing Foundry resource (FLUX.2 and vision-model calls
// without keys), and owns the vision-model deployment there.
param foundryName string
param principalId string
@description('Empty: no vision deployment (OpenRouter is used instead).')
param visionDeployment string = ''
param visionModel string = 'gpt-5-mini'
param visionModelVersion string = '2025-08-07'
param visionCapacity int = 100

var roleCognitiveServicesUser = 'a97b65f3-24c7-4388-baec-2e87135dc908'

resource foundry 'Microsoft.CognitiveServices/accounts@2024-10-01' existing = {
  name: foundryName
}

resource user 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: foundry
  name: guid(foundry.id, principalId, roleCognitiveServicesUser)
  properties: {
    principalId: principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleCognitiveServicesUser)
  }
}

// Pay per token (Global Standard): no cost while idle.
resource vision 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = if (!empty(visionDeployment)) {
  parent: foundry
  name: empty(visionDeployment) ? 'none' : visionDeployment
  sku: { name: 'GlobalStandard', capacity: visionCapacity }
  properties: {
    model: { format: 'OpenAI', name: visionModel, version: visionModelVersion }
    versionUpgradeOption: 'NoAutoUpgrade'
  }
}
