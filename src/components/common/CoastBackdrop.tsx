import React, {
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  type LayoutRectangle,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { Image } from 'expo-image';
import Svg, {
  Circle,
  Defs,
  Ellipse,
  G,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';
import type { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import {
  captureRaster,
  getRasterUri,
  rasterKey,
  subscribe,
} from './coastRaster';

type CoastProps = {
  variant: 'world' | 'hero' | 'wide' | 'small';
  fit?: 'stretch' | 'slice';
};

type LandscapeProps = CoastProps & { colors: Theme['backdrop']; birds: string };

export const CoastBackdrop = memo(function CoastBackdrop({
  variant,
  fit = 'stretch',
}: CoastProps) {
  const { theme } = useTheme();
  const raster = Platform.OS === 'android' && variant === 'world';
  const Scene = raster ? AndroidWorld : Landscape;
  return (
    <Scene
      variant={variant}
      fit={fit}
      colors={theme.backdrop}
      birds={theme.colors.textSecondary}
    />
  );
});

function useScreenFocused() {
  const navigation = useContext(NavigationContext);
  const subscribeFocus = useCallback(
    (listener: () => void) => {
      if (!navigation) return () => {};
      const removeFocus = navigation.addListener('focus', listener);
      const removeBlur = navigation.addListener('blur', listener);
      return () => {
        removeFocus();
        removeBlur();
      };
    },
    [navigation]
  );
  return useSyncExternalStore(
    subscribeFocus,
    () => navigation?.isFocused() ?? true
  );
}

// Tab and stack screens stop above the tab bar (about 89% of the window height),
// so the bar is set low enough to include them while still skipping small sheets.
const CAPTURE_MIN_FRACTION = 0.75;

function AndroidWorld(props: LandscapeProps) {
  const key = rasterKey(props.colors);
  const uri = useSyncExternalStore(subscribe, () => getRasterUri(key));
  const focused = useScreenFocused();
  const svgRef = useRef<Svg>(null);
  const { width, height } = useWindowDimensions();
  const [layout, setLayout] = useState<LayoutRectangle>();
  const fullSize =
    layout &&
    layout.width >= width * CAPTURE_MIN_FRACTION &&
    layout.height >= height * CAPTURE_MIN_FRACTION;

  useEffect(() => {
    if (uri || !focused || !fullSize) return;
    function capture() {
      if (svgRef.current) captureRaster(key, svgRef.current);
      timer = setTimeout(capture, 2000);
    }
    let timer = setTimeout(capture, 1000);
    return () => clearTimeout(timer);
  }, [key, uri, focused, fullSize]);

  if (uri) {
    return (
      <Image
        source={{ uri }}
        style={StyleSheet.absoluteFill}
        contentFit="fill"
        cachePolicy="memory"
        transition={null}
        pointerEvents="none"
        accessible={false}
      />
    );
  }

  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      onLayout={(event) => setLayout(event.nativeEvent.layout)}
    >
      <Landscape {...props} svgRef={svgRef} />
    </View>
  );
}

// Bump CAPTURE_VERSION in coastRaster.ts whenever this drawing changes.
const Landscape = memo(function Landscape({
  variant,
  fit,
  colors: c,
  birds,
  svgRef,
}: LandscapeProps & { svgRef?: React.Ref<Svg> }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const fill = (name: string) => `url(#coast${id}-${name})`;
  const world = variant === 'world';
  const wide = variant === 'wide';
  const hero = variant === 'hero';
  const sunX = hero ? 322 : wide ? 278 : 300;
  const sunY = hero ? 192 : wide ? 175 : 188;
  const radius = wide ? 62 : 47;
  const viewBox = world ? '0 0 390 844' : hero ? '0 80 390 220' : '0 0 390 360';

  return (
    <Svg
      ref={svgRef}
      width="100%"
      height="100%"
      style={world ? StyleSheet.absoluteFill : undefined}
      viewBox={viewBox}
      preserveAspectRatio={fit === 'slice' ? 'xMidYMid slice' : 'none'}
      pointerEvents="none"
      accessible={false}
    >
      <Defs>
        <LinearGradient id={`coast${id}-air`} x2="0%" y2="100%">
          <Stop offset="0" stopColor={c.sky} />
          <Stop offset="1" stopColor={c.horizon} />
        </LinearGradient>
        <LinearGradient id={`coast${id}-water`} x2="0%" y2="100%">
          <Stop offset="0" stopColor={c.sea} />
          <Stop offset="0.5" stopColor={c.deep} />
          <Stop offset="1" stopColor={c.base} />
        </LinearGradient>
        <RadialGradient
          id={`coast${id}-halo`}
          cx="50%"
          cy="50%"
          rx="50%"
          ry="50%"
        >
          <Stop offset="0" stopColor={c.halo} stopOpacity={0.94} />
          <Stop offset="1" stopColor={c.halo} stopOpacity={0} />
        </RadialGradient>
        <LinearGradient id={`coast${id}-fade`} x2="0%" y2="100%">
          <Stop offset="0" stopColor={c.base} stopOpacity={0} />
          <Stop offset="1" stopColor={c.base} />
        </LinearGradient>
        <LinearGradient id={`coast${id}-fog`} x2="100%" y2="0%">
          <Stop offset="0" stopColor={c.mist} stopOpacity={0.99} />
          <Stop offset="0.39" stopColor={c.mist} stopOpacity={0.93} />
          <Stop offset="0.63" stopColor={c.mist} stopOpacity={0} />
        </LinearGradient>
        <LinearGradient id={`coast${id}-left`} x1="55%" x2="30%" y2="100%">
          <Stop offset="0" stopColor="#497cff" />
          <Stop offset="0.5" stopColor="#323fee" />
          <Stop offset="1" stopColor="#2421af" />
        </LinearGradient>
        <LinearGradient id={`coast${id}-right`} x1="20%" x2="85%" y2="100%">
          <Stop offset="0" stopColor="#3df6ff" />
          <Stop offset="0.5" stopColor="#009ff8" />
          <Stop offset="1" stopColor="#2254ed" />
        </LinearGradient>
      </Defs>
      <Rect width="390" height="845" fill={c.base} />
      <G transform={world ? 'scale(1 1.73)' : undefined}>
        <Rect width="390" height="253" fill={fill('air')} />
        <G opacity={world ? c.land : 1}>
          <Ellipse
            cx={sunX}
            cy={sunY}
            rx="176"
            ry="154"
            fill={fill('halo')}
            opacity={world ? c.sunOpacity : undefined}
          />
          <Ellipse
            cx={sunX}
            cy={sunY}
            rx={world ? 54 : radius}
            ry={world ? 31 : radius}
            fill={c.sun}
            opacity={world ? c.sunOpacity : undefined}
          />
          {c.stars > 0 && (
            <G opacity={c.stars} fill="white">
              {Array.from({ length: 62 }, (_, i) => (
                <Circle
                  key={i}
                  cx={(i * 163) % 390}
                  cy={(i * i * 13 + 29) % 220}
                  r={0.32 + (i % 4) * 0.21}
                  opacity={0.32 + (i % 5) * 0.14}
                />
              ))}
            </G>
          )}
          <G fill={c.sun} opacity=".78">
            <Path d="M-8 125 99 135 26 132 81 137-4 133ZM402 111 316 125 406 117ZM383 126 344 130 406 124ZM149 167 219 161 206 164 260 162 194 168Z" />
          </G>
          <Path
            fill={c.far}
            d="M0 186 22 199 51 201 84 216 127 213 152 222 185 219 199 214 213 215 251 193 282 205 315 194 326 196 342 184 359 181 390 158V254H0Z"
          />
          <Path
            fill={c.near}
            d="M0 201 38 219 68 218 107 230 153 226 165 231 185 229 202 232 223 226 245 227 285 208 299 211 343 202 361 191 375 191 390 182V254H0Z"
          />
          <Path
            fill={c.coast}
            d="M0 220 25 226 49 238 85 239 124 246 145 244 170 250H0ZM255 250 304 239 323 238 349 224 365 220 390 204V251Z"
          />
          <Path
            fill={fill('water')}
            d={world ? 'M0 249H390V406H0Z' : 'M0 249H390V389H0Z'}
          />
          <Path
            fill={c.sun}
            opacity=".73"
            d="M154 251 365 249 301 253 340 254 262 256 362 258 252 261 328 263 223 264 247 259 175 258 270 254Z"
          />
          {Array.from({ length: 57 }, (_, i) => (
            <Path
              key={i}
              fill={i % 3 ? c.sun : c.coast}
              opacity={0.23 + (i % 5) * 0.12}
              d={`M${((i * 83) % 451) - 58} ${251 + ((i * 31) % 107)}l${26 + (i % 7) * 9} -1.4 -19 1.6Z`}
            />
          ))}
        </G>
      </G>
      {world ? (
        <G>
          <Rect width="390" height="400" y="339" fill={fill('fade')} />
          <Path fill={c.base} opacity=".33" d="M0 321H390V844H0Z" />
        </G>
      ) : (
        <G>
          {hero && <Rect y="80" width="390" height="220" fill={fill('fog')} />}
          <G fill={c.sun}>
            {[
              [330, 139, 6],
              [344, 128, 3.2],
              [323, 120, 2.5],
              [353, 277, 5],
              [wide ? 77 : 202, 280, 3.4],
            ].map(([x, y, r]) => (
              <Path
                key={x}
                transform={`translate(${x} ${y}) scale(${r})`}
                d="M0-1.3Q.09-.09 1 0 .09.1 0 1.3Q-.09.1-1 0-.09-.1 0-1.3"
              />
            ))}
          </G>
          <G
            fill={birds}
            opacity=".85"
            transform={wide ? 'translate(50 132)' : 'translate(202 146)'}
          >
            <Path d="M0 1q6-1 10 2 3-6 10-7-6 3-9 10Q6 2 0 1M-15 18q4-1 7 1 2-3 6-4-4 2-6 6-3-2-7-3M21 24q3 0 5 1 1-2 5-3-3 2-5 5Z" />
          </G>
          <G
            transform={
              variant === 'small'
                ? 'translate(114 81) scale(1 .99)'
                : wide
                  ? 'translate(85 44) scale(1.21)'
                  : 'translate(202 98) scale(.93)'
            }
          >
            <Path
              fill="#173583"
              opacity=".53"
              d="M18 182 163 177 148 182 178 183 102 187 136 190 64 193 125 196 72 198 22 197 80 193 46 192 65 188 11 189 50 185Z"
            />
            <Path
              fill="#f6ffff"
              d="M-19 181 95 178 208 173 166 177 181 178 53 183Z"
            />
            <Path
              d="M29 166 79 4 165 157M79 4 92 162"
              fill="none"
              stroke="#243885"
              strokeWidth="1"
            />
            <Path d="M5 159Q57 102 79 4L88 151Z" fill={fill('left')} />
            <Path d="M6 159Q55 94 79 5Q59 101 44 118Z" fill="#5787ff" />
            <Path d="M39 156Q75 88 79 4L88 151Z" fill="#211c9e" />
            <Path d="M57 154Q83 86 79 4L88 151Z" fill="#2857e6" />
            <Path
              d="M81 2Q160 52 169 143L97 151Q112 85 81 2Z"
              fill={fill('right')}
            />
            <Path d="M81 2Q151 52 169 143Q166 60 81 2" fill="#80f5ff" />
            <Path d="M81 2Q137 83 142 146L97 151Q113 90 81 2" fill="#1959e0" />
            <Path
              d="M81 2Q117 79 116 149L97 151Q112 90 81 2"
              fill="#1737ae"
              opacity=".72"
            />
            <Path
              d="M66 55 82 53M48 99 85 95M24 135 87 129M98 54 136 49M103 95 158 89M101 128 165 121"
              fill="none"
              stroke="#b4ecff"
              opacity=".35"
              strokeWidth=".8"
            />
            <Path d="M79 5 91 160" stroke="#0f215e" strokeWidth="2.2" />
            <Path
              d="M12 166 178 151Q161 174 135 178Q76 184 28 179Z"
              fill="#0c195b"
            />
            <Path
              d="M11 165 53 162 72 155 113 152 126 156 181 149 175 155Q121 170 20 174Z"
              fill="white"
            />
            <Path
              fill="#325ad3"
              d="M15 169Q93 167 176 154L168 162Q98 177 20 174ZM65 161 74 157 85 156 84 159ZM88 156 110 154 117 157 88 159Z"
            />
            <Path d="M23 176Q99 177 164 164Q115 178 26 178Z" fill="#6eeaff" />
          </G>
        </G>
      )}
    </Svg>
  );
});
