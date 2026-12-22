import type { Meta, StoryObj } from '@storybook/react-vite'
import { MapContainer } from 'react-leaflet'
import { MapAutoResize } from './MapAutoResize'
import { MapContent } from './MapContent'
import { plannedRouteStops, positionGroups } from './mapStorybookData'

const meta = {
  component: MapContent,
  title: 'Map/MapContent',
  parameters: {
    eyes: {
      waitBeforeCapture: 15000,
    },
  },
  decorators: [
    (Story) => {
      return (
        <div className="map-info">
          <MapContainer center={[32.3057988, 34.85478613]} zoom={13} scrollWheelZoom={false}>
            {/* Storybook's delayed "preparing" state can still be hiding #storybook-root when
                the map mounts, so without this the map keeps a 0×0 size and draws off-centre. */}
            <MapAutoResize />
            <Story />
          </MapContainer>
        </div>
      )
    },
  ],
  args: {
    plannedRouteStops: [],
    positionGroups: [],
    showNavigationButtons: true,
  },
  argTypes: {
    positionGroups: {
      control: false,
      table: {
        type: { summary: 'PositionGroup[]' },
      },
    },
    plannedRouteStops: {
      control: false,
      table: {
        type: { summary: 'BusStop[]' },
      },
    },
    showNavigationButtons: {
      control: 'boolean',
    },
  },
} satisfies Meta<typeof MapContent>

export default meta

type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const WhitData: Story = {
  args: {
    plannedRouteStops: plannedRouteStops,
    positionGroups: positionGroups,
  },
}
