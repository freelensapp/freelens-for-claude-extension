/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// The custom resources whose menu has "Ask Claude": the ones that the other
// extensions of the freelensapp organization and the Istio extension of
// nidiodolfini work with, and those of Argo CD and the Prometheus Operator. The
// host shows a menu item only for a kind and API versions registered in
// advance, so there is no entry for "any custom resource";
// freelensapp/freelens#3467 asks for one, and replaces this list.

interface CustomResourceGroup {
  group: string;
  versions: readonly string[];
  kinds: readonly string[];
}

const CUSTOM_RESOURCE_GROUPS: readonly CustomResourceGroup[] = [
  { group: "acme.cert-manager.io", versions: ["v1"], kinds: ["Challenge", "Order"] },
  {
    group: "addons.cluster.x-k8s.io",
    versions: ["v1beta2"],
    kinds: ["ClusterResourceSet", "ClusterResourceSetBinding"],
  },
  { group: "argoproj.io", versions: ["v1alpha1"], kinds: ["Application", "ApplicationSet", "AppProject"] },
  { group: "barmancloud.cnpg.io", versions: ["v1"], kinds: ["ObjectStore"] },
  { group: "bootstrap.cluster.x-k8s.io", versions: ["v1beta2"], kinds: ["KubeadmConfig", "KubeadmConfigTemplate"] },
  {
    group: "cert-manager.io",
    versions: ["v1"],
    kinds: ["Certificate", "CertificateRequest", "ClusterIssuer", "Issuer"],
  },
  {
    group: "cluster.x-k8s.io",
    versions: ["v1beta2"],
    kinds: ["ClusterClass", "Machine", "MachineDeployment", "MachineHealthCheck", "MachinePool", "MachineSet"],
  },
  { group: "cluster.x-k8s.io", versions: ["v1beta2", "v1beta1"], kinds: ["Cluster"] },
  { group: "clusterctl.cluster.x-k8s.io", versions: ["v1alpha3"], kinds: ["Provider"] },
  {
    group: "config.projectsveltos.io",
    versions: ["v1beta1"],
    kinds: ["ClusterConfiguration", "ClusterProfile", "ClusterReport", "ClusterSummary", "Profile"],
  },
  { group: "controlplane.cluster.x-k8s.io", versions: ["v1beta2"], kinds: ["KubeadmControlPlane"] },
  { group: "controlplane.cluster.x-k8s.io", versions: ["v1alpha2"], kinds: ["KamajiControlPlane"] },
  { group: "digitalis.io", versions: ["v1"], kinds: ["ValsSecret"] },
  { group: "digitalis.io", versions: ["v1beta1"], kinds: ["DbSecret"] },
  { group: "eventing.keda.sh", versions: ["v1alpha1"], kinds: ["CloudEventSource", "ClusterCloudEventSource"] },
  { group: "extensions.istio.io", versions: ["v1alpha1"], kinds: ["WasmPlugin"] },
  {
    group: "external-secrets.io",
    versions: ["v1", "v1beta1"],
    kinds: ["ClusterExternalSecret", "ClusterSecretStore", "ExternalSecret", "SecretStore"],
  },
  { group: "external-secrets.io", versions: ["v1alpha1"], kinds: ["PushSecret"] },
  { group: "fleet.kubeswift.io", versions: ["v1alpha1"], kinds: ["Cluster"] },
  {
    group: "fluxcd.controlplane.io",
    versions: ["v1"],
    kinds: ["FluxInstance", "FluxReport", "ResourceSet", "ResourceSetInputProvider"],
  },
  {
    group: "gateway.networking.k8s.io",
    versions: ["v1"],
    kinds: ["GRPCRoute", "ListenerSet", "TLSRoute"],
  },
  {
    group: "gateway.networking.k8s.io",
    versions: ["v1", "v1beta1"],
    kinds: ["Gateway", "GatewayClass", "HTTPRoute", "ReferenceGrant"],
  },
  { group: "gateway.networking.k8s.io", versions: ["v1", "v1alpha3"], kinds: ["BackendTLSPolicy"] },
  { group: "gateway.networking.k8s.io", versions: ["v1", "v1alpha2"], kinds: ["TCPRoute", "UDPRoute"] },
  {
    group: "gateway.networking.x-k8s.io",
    versions: ["v1alpha1"],
    kinds: ["XBackend", "XBackendTrafficPolicy", "XMesh", "XTelemetryPolicy"],
  },
  { group: "gpu.kubeswift.io", versions: ["v1alpha1"], kinds: ["SwiftGPUNode", "SwiftGPUProfile"] },
  { group: "helm.toolkit.fluxcd.io", versions: ["v2", "v2beta2", "v2beta1"], kinds: ["HelmRelease"] },
  { group: "image.kubeswift.io", versions: ["v1alpha1"], kinds: ["SwiftImage"] },
  { group: "image.toolkit.fluxcd.io", versions: ["v1", "v1beta2"], kinds: ["ImagePolicy", "ImageRepository"] },
  { group: "image.toolkit.fluxcd.io", versions: ["v1", "v1beta2", "v1beta1"], kinds: ["ImageUpdateAutomation"] },
  { group: "ipam.cluster.x-k8s.io", versions: ["v1beta2"], kinds: ["IPAddress", "IPAddressClaim"] },
  { group: "kafka.strimzi.io", versions: ["v1beta2"], kinds: ["Kafka"] },
  { group: "kamaji.clastix.io", versions: ["v1alpha1"], kinds: ["DataStore", "TenantControlPlane"] },
  { group: "karpenter.azure.com", versions: ["v1beta1", "v1alpha2"], kinds: ["AKSNodeClass"] },
  { group: "karpenter.k8s.aws", versions: ["v1"], kinds: ["EC2NodeClass"] },
  { group: "karpenter.k8s.gcp", versions: ["v1alpha1"], kinds: ["GCECustomMachineType", "GCENodeClass"] },
  { group: "karpenter.sh", versions: ["v1"], kinds: ["NodeClaim", "NodePool"] },
  { group: "karpenter.sh", versions: ["v1alpha1"], kinds: ["NodeOverlay"] },
  {
    group: "keda.sh",
    versions: ["v1alpha1"],
    kinds: ["ClusterTriggerAuthentication", "ScaledJob", "ScaledObject", "TriggerAuthentication"],
  },
  { group: "kernel.kubeswift.io", versions: ["v1alpha1"], kinds: ["SwiftKernel"] },
  { group: "klio.cnpg.io", versions: ["v1alpha1"], kinds: ["PluginConfiguration"] },
  { group: "kustomize.toolkit.fluxcd.io", versions: ["v1"], kinds: ["Kustomization"] },
  {
    group: "lib.projectsveltos.io",
    versions: ["v1beta1"],
    kinds: ["Classifier", "EventSource", "EventTrigger", "SveltosCluster"],
  },
  { group: "migration.kubeswift.io", versions: ["v1alpha1"], kinds: ["SwiftMigration"] },
  {
    group: "monitoring.coreos.com",
    versions: ["v1"],
    kinds: ["Alertmanager", "PodMonitor", "Probe", "Prometheus", "PrometheusRule", "ServiceMonitor", "ThanosRuler"],
  },
  { group: "monitoring.coreos.com", versions: ["v1alpha1"], kinds: ["PrometheusAgent", "ScrapeConfig"] },
  { group: "monitoring.coreos.com", versions: ["v1beta1", "v1alpha1"], kinds: ["AlertmanagerConfig"] },
  { group: "networking.istio.io", versions: ["v1alpha3"], kinds: ["EnvoyFilter"] },
  {
    group: "networking.istio.io",
    versions: ["v1", "v1beta1", "v1alpha3"],
    kinds: ["DestinationRule", "Gateway", "ServiceEntry", "Sidecar", "VirtualService", "WorkloadEntry"],
  },
  { group: "notification.toolkit.fluxcd.io", versions: ["v1"], kinds: ["Receiver"] },
  { group: "notification.toolkit.fluxcd.io", versions: ["v1", "v1beta3", "v1beta2"], kinds: ["Alert", "Provider"] },
  {
    group: "operator.cluster.x-k8s.io",
    versions: ["v1alpha2"],
    kinds: [
      "AddonProvider",
      "BootstrapProvider",
      "ControlPlaneProvider",
      "CoreProvider",
      "InfrastructureProvider",
      "IPAMProvider",
      "RuntimeExtensionProvider",
    ],
  },
  {
    group: "postgresql.cnpg.io",
    versions: ["v1"],
    kinds: [
      "Backup",
      "Cluster",
      "ClusterImageCatalog",
      "Database",
      "DatabaseRole",
      "FailoverQuorum",
      "ImageCatalog",
      "Pooler",
      "Publication",
      "ScheduledBackup",
      "Subscription",
    ],
  },
  { group: "rabbitmq.com", versions: ["v1beta1"], kinds: ["RabbitmqCluster"] },
  { group: "runtime.cluster.x-k8s.io", versions: ["v1beta2"], kinds: ["ExtensionConfig"] },
  {
    group: "sandbox.kubeswift.io",
    versions: ["v1alpha1"],
    kinds: ["SwiftArtifactPlacement", "SwiftArtifactVerificationPolicy", "SwiftSandbox", "SwiftSandboxPool"],
  },
  {
    group: "security.istio.io",
    versions: ["v1", "v1beta1"],
    kinds: ["AuthorizationPolicy", "PeerAuthentication", "RequestAuthentication"],
  },
  { group: "seed.kubeswift.io", versions: ["v1alpha1"], kinds: ["SwiftSeedProfile"] },
  {
    group: "snapshot.kubeswift.io",
    versions: ["v1alpha1"],
    kinds: ["SwiftRestore", "SwiftSnapshot", "SwiftSnapshotSchedule"],
  },
  { group: "snapshot.storage.k8s.io", versions: ["v1"], kinds: ["VolumeSnapshot", "VolumeSnapshotClass"] },
  { group: "source.extensions.fluxcd.io", versions: ["v1beta1"], kinds: ["ArtifactGenerator"] },
  { group: "source.toolkit.fluxcd.io", versions: ["v1"], kinds: ["ExternalArtifact", "GitRepository"] },
  {
    group: "source.toolkit.fluxcd.io",
    versions: ["v1", "v1beta2"],
    kinds: ["Bucket", "HelmChart", "HelmRepository", "OCIRepository"],
  },
  {
    group: "storage.kubeswift.io",
    versions: ["v1alpha1"],
    kinds: ["SwiftClusterStorageLocation", "SwiftStorageLocation"],
  },
  { group: "swift.kubeswift.io", versions: ["v1alpha1"], kinds: ["SwiftGuest", "SwiftGuestClass", "SwiftGuestPool"] },
  { group: "telemetry.istio.io", versions: ["v1", "v1alpha1"], kinds: ["Telemetry"] },
  {
    group: "velero.io",
    versions: ["v1"],
    kinds: [
      "Backup",
      "BackupRepository",
      "BackupStorageLocation",
      "PodVolumeBackup",
      "PodVolumeRestore",
      "Restore",
      "Schedule",
      "VolumeSnapshotLocation",
    ],
  },
  { group: "velero.io", versions: ["v2alpha1"], kinds: ["DataDownload", "DataUpload"] },
];

/** One entry per kind and group, in the form of a `kubeObjectMenuItems` registration. */
export const customResources = CUSTOM_RESOURCE_GROUPS.flatMap(({ group, versions, kinds }) =>
  kinds.map((kind) => ({ kind, apiVersions: versions.map((version) => `${group}/${version}`) })),
);
