import { Canvas, useFrame } from '@react-three/fiber';
import { Float } from '@react-three/drei';
import { useRef } from 'react';
import type { Group } from 'three';
import { useGameStore } from '../stores/useGameStore';

function Blaster() {
  const group = useRef<Group>(null);
  useFrame(({ clock, pointer }) => {
    if (!group.current) return;
    const t = clock.getElapsedTime();
    group.current.rotation.y = -0.55 + Math.sin(t * 0.45) * 0.14 + pointer.x * 0.12;
    group.current.rotation.x = 0.08 + Math.cos(t * 0.6) * 0.04 - pointer.y * 0.06;
  });
  return (
    <group ref={group} position={[0.35, 0.15, 0]} rotation={[0.08, -0.55, 0]}>
      {/* receiver */}
      <mesh position={[0, 0, 0]}>
        <boxGeometry args={[2.5, 0.42, 0.5]} />
        <meshStandardMaterial color="#161c24" metalness={0.85} roughness={0.32} />
      </mesh>
      {/* barrel */}
      <mesh position={[1.65, 0.08, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.11, 0.13, 1.15, 24]} />
        <meshStandardMaterial color="#232c38" metalness={0.9} roughness={0.25} />
      </mesh>
      {/* emitter tip */}
      <mesh position={[2.28, 0.08, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.07, 0.1, 0.22, 24]} />
        <meshStandardMaterial color="#22d3ee" emissive="#0891b2" emissiveIntensity={2.4} />
      </mesh>
      {/* energy cell */}
      <mesh position={[0.25, -0.02, 0.27]}>
        <boxGeometry args={[0.95, 0.2, 0.05]} />
        <meshStandardMaterial color="#22d3ee" emissive="#0e7490" emissiveIntensity={1.8} />
      </mesh>
      {/* top rail + sight */}
      <mesh position={[-0.1, 0.3, 0]}>
        <boxGeometry args={[1.7, 0.1, 0.24]} />
        <meshStandardMaterial color="#0d1117" metalness={0.8} roughness={0.4} />
      </mesh>
      <mesh position={[0.45, 0.48, 0]}>
        <boxGeometry args={[0.34, 0.26, 0.2]} />
        <meshStandardMaterial color="#1b2430" metalness={0.85} roughness={0.3} />
      </mesh>
      <mesh position={[0.63, 0.48, 0]}>
        <boxGeometry args={[0.03, 0.16, 0.14]} />
        <meshStandardMaterial color="#67e8f9" emissive="#155e75" emissiveIntensity={1.4} />
      </mesh>
      {/* grip */}
      <mesh position={[-0.55, -0.55, 0]} rotation={[0, 0, 0.32]}>
        <boxGeometry args={[0.34, 0.85, 0.42]} />
        <meshStandardMaterial color="#11161e" metalness={0.6} roughness={0.5} />
      </mesh>
      {/* stock */}
      <mesh position={[-1.55, -0.08, 0]} rotation={[0, 0, -0.1]}>
        <boxGeometry args={[0.75, 0.5, 0.4]} />
        <meshStandardMaterial color="#141a22" metalness={0.75} roughness={0.38} />
      </mesh>
      {/* orange safety accent */}
      <mesh position={[-0.95, 0.24, 0.26]}>
        <boxGeometry args={[0.28, 0.06, 0.03]} />
        <meshStandardMaterial color="#f97316" emissive="#9a3412" emissiveIntensity={0.9} />
      </mesh>
    </group>
  );
}

function ArenaBackdrop() {
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -1.55, 0]} receiveShadow>
        <planeGeometry args={[30, 30]} />
        <meshStandardMaterial color="#0a0e13" metalness={0.4} roughness={0.7} />
      </mesh>
      <gridHelper args={[30, 30, '#164e63', '#12202b']} position={[0, -1.53, 0]} />
      {[
        [-4.4, -0.7, -3.4, 0.4],
        [4.6, -0.85, -3.8, -0.3],
        [-3.2, -1.05, -5.2, 0.9],
        [3.1, -1.1, -5.6, 0.2],
      ].map(([x, y, z, r], i) => (
        <mesh key={i} position={[x, y, z]} rotation={[0, r, 0]}>
          <boxGeometry args={[1.7, 1.7, 0.35]} />
          <meshStandardMaterial color="#111922" metalness={0.65} roughness={0.45} />
        </mesh>
      ))}
      {[-5.5, 0, 5.5].map((x) => (
        <mesh key={x} position={[x, 1.6, -6.5]}>
          <boxGeometry args={[0.12, 5.5, 0.12]} />
          <meshStandardMaterial color="#22d3ee" emissive="#0e7490" emissiveIntensity={1.1} />
        </mesh>
      ))}
    </group>
  );
}

export default function HeroScene() {
  const quality = useGameStore((s) => s.quality);
  const dpr: [number, number] = quality === 'low' ? [1, 1.25] : quality === 'high' ? [1, 2] : [1, 1.6];
  return (
    <Canvas
      dpr={dpr}
      camera={{ position: [0, 0.7, 7.2], fov: 42 }}
      gl={{ antialias: quality !== 'low', powerPreference: 'high-performance' }}
      style={{ position: 'absolute', inset: 0 }}
    >
      <color attach="background" args={['#07090c']} />
      <fog attach="fog" args={['#07090c', 9, 20]} />
      <ambientLight intensity={0.35} />
      <directionalLight position={[4, 6, 4]} intensity={1.6} color="#dbeafe" />
      <pointLight position={[-4, 2, 3]} intensity={18} color="#0891b2" />
      <pointLight position={[4, -1, 2]} intensity={8} color="#1d4ed8" />
      <ArenaBackdrop />
      <Float speed={1.6} rotationIntensity={0.12} floatIntensity={0.35}>
        <Blaster />
      </Float>
    </Canvas>
  );
}
