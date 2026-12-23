import { styled } from '@mui/material/styles'
import { Layout } from 'antd'
import { lazy, Suspense, useState } from 'react'
import { Link, Outlet } from 'react-router'
import { EasterEgg } from 'src/pages/components/EasterEgg/EasterEgg'
import { Envelope } from 'src/pages/components/EasterEgg/Envelope'
import Preloader from 'src/shared/Preloader'
import { AppFooter } from './AppFooter'
import MainHeader from './header/Header'
import LayoutContext from './LayoutContext'
import SideBar from './sidebar/SideBar'

const { Content } = Layout

const SqlTerminal = lazy(() => import('src/pages/components/SqlTerminal/SqlTerminal'))

const StyledLayout = styled(Layout)({
  height: '100vh',
  overflow: 'hidden',
  flexDirection: 'column',
})
// antd only sets `flex-direction: row` when it finds a Sider among its direct children;
// SideBar wraps its Sider in a fragment, so the row direction has to be stated here.
const StyledMainSection = styled(Layout)({
  flexDirection: 'row',
  flex: 1,
  minHeight: 0,
})
const StyledContent = styled(Content)({
  margin: '24px 16px 0',
  overflow: 'auto',
})
const StyledBody = styled('div')({
  padding: '0 24px',
  minHeight: 360,
  // Keep natural height so tall content scrolls the container instead of being
  // squished by the flex layout.
  flexShrink: 0,
})

export function MainLayout() {
  const [sqlTerminalOpen, setSqlTerminalOpen] = useState(false)
  return (
    <StyledLayout className="main">
      <LayoutContext>
        <MainHeader />
        <StyledMainSection>
          <SideBar />
          <StyledContent id="main-content">
            <StyledBody>
              <Suspense fallback={<Preloader />}>
                <Outlet />
                <EasterEgg code="storybook">
                  <a href="/storybook/index.html">
                    <Envelope />
                  </a>
                </EasterEgg>
                <EasterEgg code="geek">
                  <Link to="/data-research">
                    <Envelope />
                  </Link>
                </EasterEgg>
                <EasterEgg code="clickhouse">
                  <Link to="/stride-lite-status">
                    <Envelope />
                  </Link>
                </EasterEgg>
                <EasterEgg code="sql" autohide={false} onShow={() => setSqlTerminalOpen(true)} />
              </Suspense>
            </StyledBody>
            <AppFooter />
          </StyledContent>
        </StyledMainSection>
        {sqlTerminalOpen && (
          <Suspense>
            <SqlTerminal onClose={() => setSqlTerminalOpen(false)} />
          </Suspense>
        )}
      </LayoutContext>
    </StyledLayout>
  )
}
