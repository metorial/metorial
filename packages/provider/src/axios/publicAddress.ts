import { BlockList, isIP } from 'node:net';

let reservedIpv4 = new BlockList();
for (let [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3]
] as const) {
  reservedIpv4.addSubnet(network, prefix);
}

// Azure platform virtual IP
reservedIpv4.addAddress('168.63.129.16');

// Only global unicast is public. That leaves out mapped, NAT64, unique local and link-local addresses.
let globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');

let reservedIpv6 = new BlockList();
reservedIpv6.addSubnet('2001::', 23, 'ipv6');
reservedIpv6.addSubnet('2001:db8::', 32, 'ipv6');
reservedIpv6.addSubnet('2002::', 16, 'ipv6');
reservedIpv6.addSubnet('3fff::', 20, 'ipv6');

export let isPublicAddress = (address: string) => {
  let family = isIP(address);
  if (family === 4) return !reservedIpv4.check(address);

  return (
    family === 6 && globalIpv6.check(address, 'ipv6') && !reservedIpv6.check(address, 'ipv6')
  );
};
