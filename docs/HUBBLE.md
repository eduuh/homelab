# Hubble Network Observability

Hubble provides deep network visibility for the Kubernetes cluster, enabling real-time flow inspection and service dependency mapping.

## Components

### Hubble Relay
- **Purpose**: Aggregates flow data from all Cilium agents across the cluster
- **Port**: 4245 (gRPC)
- **Location**: `kube-system` namespace

### Hubble UI
- **Purpose**: Web-based service dependency map and flow visualization
- **Access**: https://hubble.eduuh.com
- **Features**:
  - Real-time service dependency graph
  - L7 protocol visibility (HTTP, gRPC, DNS)
  - Network policy insights
  - Flow filtering and inspection

### Hubble CLI
The Hubble CLI can be installed locally to inspect flows from the terminal:

```bash
# Install Hubble CLI
HUBBLE_VERSION=$(curl -s https://raw.githubusercontent.com/cilium/hubble/master/stable.txt)
curl -L --remote-name-all https://github.com/cilium/hubble/releases/download/$HUBBLE_VERSION/hubble-linux-amd64.tar.gz{,.sha256sum}
sha256sum --check hubble-linux-amd64.tar.gz.sha256sum
sudo tar xzvfC hubble-linux-amd64.tar.gz /usr/local/bin
rm hubble-linux-amd64.tar.gz{,.sha256sum}

# Port-forward Hubble Relay
kubectl port-forward -n kube-system svc/hubble-relay 4245:80

# Watch flows
hubble observe --server localhost:4245

# Filter by namespace
hubble observe --namespace default --server localhost:4245

# Filter by pod
hubble observe --pod my-pod --server localhost:4245
```

## Prerequisites

**Cilium CNI must be deployed** before Hubble can function. Hubble relies on Cilium agents running on each node to collect flow data.

## Security

- All components run with non-root users and dropped capabilities
- Pod Security Standards: Enforces `privileged` policy (required for network observability)
- TLS between Hubble Relay and Cilium agents (optional, configured via ConfigMap)

## Monitoring

Access Hubble UI at https://hubble.eduuh.com to visualize:
- Service-to-service communication
- Network policy effects
- DNS queries and responses
- HTTP/gRPC request patterns
- Connection failures and latencies

## Troubleshooting

```bash
# Check Hubble Relay status
kubectl get pods -n kube-system -l app.kubernetes.io/name=hubble-relay

# Check Hubble UI status
kubectl get pods -n kube-system -l app.kubernetes.io/name=hubble-ui

# View Hubble Relay logs
kubectl logs -n kube-system -l app.kubernetes.io/name=hubble-relay

# Verify Cilium is running
kubectl get pods -n kube-system -l k8s-app=cilium
```

## Configuration

The Hubble Relay configuration is managed via ConfigMap `hubble-relay-config` in the `kube-system` namespace. Key settings:
- `peer-service`: Cilium peer service endpoint
- `listen-address`: gRPC listener port
- `disable-server-tls`: TLS configuration (currently disabled for simplicity)

## License

Apache 2.0 (part of the Cilium project)
