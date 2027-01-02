import { describe, expect, it } from 'vitest';
import { isPublicAddress } from './publicAddress';

describe('isPublicAddress', () => {
  it.each([
    '1.1.1.1',
    '140.82.112.3',
    '172.32.0.1',
    '2606:4700:4700::1111',
    '2a00:1450::1'
  ])('accepts %s', address => expect(isPublicAddress(address)).toBe(true));

  it.each([
    '0.0.0.0',
    '10.0.0.5',
    '100.64.0.1',
    '127.0.0.1',
    '168.63.129.16',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:10.0.0.5',
    '::ffff:1.1.1.1',
    '64:ff9b::a00:5',
    '2001:db8::1',
    '2002:a00:5::1',
    'fc00::1',
    'fd00:ec2::254',
    'fe80::1',
    'ff02::1',
    'example.com',
    ''
  ])('refuses %s', address => expect(isPublicAddress(address)).toBe(false));
});
